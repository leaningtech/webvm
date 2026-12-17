import { get, writable } from 'svelte/store';
import { browser } from '$app/environment'
import { aiActivity } from '$lib/activities.js'
import { tryPlausible } from '$lib/plausible.js';

import Anthropic from '@anthropic-ai/sdk';

// Effort levels are calibrated per model, so they travel together. Anthropic's computer use
// results for Sonnet 5.5 are at "high", which is also its default. Opus 5.5 at its default
// "medium" already matches what Opus 5 reached at much higher effort, and it costs twice as
// much per token, so we stay there.
const MODELS = {
	sonnet: { id: "claude-sonnet-5-5", effort: "high" },
	opus: { id: "claude-opus-5-5", effort: "medium" },
};
const DEFAULT_MODEL = "sonnet";
// Progress notes between tool calls come back as thinking blocks on these models, and are
// only readable with the "updates" display. Context management keeps old screenshots
// from piling up.
const BETAS = ["thinking-display-updates-2026-08-18", "context-management-2025-06-27"];
const SYSTEM_PROMPT = "You are running on a virtualized machine. Wait some extra time after all operations to compensate for slowdown.";
// Exact text the API expects for the actions of a batch that follow a failed one
const SKIPPED_ACTION = "Not executed: an earlier computer action in this turn failed.";

var client = null;
// The conversation as sent to the API. It is append-only: the model's thinking blocks are
// bound to the exact history that produced them, so editing earlier turns (as we used to
// do to drop old screenshots) would invalidate them.
var messages = [];
// What the panel shows, kept separately so errors and notes never end up in the API history
var displayItems = [];
var stopFlag = false;
var currentStream = null;
var lastScreenshot = null;
var screenshotCanvas = null;
var screenshotCtx = null;
// Cursor position in screenshot coordinates, as last set by the AI. We track it ourselves
// so that user movements do not throw off clicks without explicit coordinates.
var cursorPos = null;

export function setApiKey(key)
{
	client = new Anthropic({apiKey: key, dangerouslyAllowBrowser: true});
	clearMessageHistory();
	localStorage.setItem("anthropic-api-key", key);
	apiState.set("READY");
	tryPlausible("ClaudeAI Key");
}

function clearApiKey()
{
	localStorage.removeItem("anthropic-api-key");
	apiState.set("KEY_REQUIRED");
}

// Check a key the user just entered, instead of waiting for the first prompt to fail.
// Retrieving the model costs no tokens and also tells us whether the key can use it.
export async function checkApiKey()
{
	var modelId = currentModel().id;
	try
	{
		var model = await client.models.retrieve(modelId);
		addTransientItem("info", "fa-circle-check", `API key accepted, using ${model.display_name}`, 4000);
	}
	catch(e)
	{
		if(e instanceof Anthropic.AuthenticationError)
		{
			addDisplayItem("error", "fa-triangle-exclamation", "Invalid API key");
			clearApiKey();
		}
		else if(e instanceof Anthropic.NotFoundError)
		{
			addDisplayItem("error", "fa-triangle-exclamation", `This API key cannot use ${modelId}`);
		}
		// Anything else, such as a network error, will show up again on the first prompt
	}
}

function currentModel()
{
	return MODELS[get(selectedModel)];
}

// The model can only change before the first prompt. The API would accept a switch later on,
// but it silently drops the thinking blocks the new model cannot read (every Opus block when
// going back to Sonnet) and the cache starts over, and the panel could not tell which model
// wrote what.
export function setModel(key)
{
	if(!MODELS[key] || get(conversationStarted))
		return;
	selectedModel.set(key);
	localStorage.setItem("anthropic-model", key);
}

function addDisplayItem(role, icon, text, isAction)
{
	var item = {role: role, icon: icon, text: text, isAction: !!isAction};
	displayItems.push(item);
	messageList.set(displayItems);
	return item;
}

function addTransientItem(role, icon, text, timeoutMs)
{
	var item = addDisplayItem(role, icon, text);
	setTimeout(function()
	{
		// The history may have been cleared in the meantime
		var index = displayItems.indexOf(item);
		if(index < 0)
			return;
		displayItems.splice(index, 1);
		messageList.set(displayItems);
	}, timeoutMs);
}

function describeToolUse(block)
{
	var input = block.input || {};
	var at = Array.isArray(input.coordinate) ? ` at (${input.coordinate[0]}, ${input.coordinate[1]})` : "";
	switch(block.name)
	{
		case "bash":
			return ["fa-terminal", input.command ? input.command : "Restart shell"];
		case "screenshot":
			return ["fa-desktop", "Screenshot"];
		case "zoom":
			return ["fa-magnifying-glass-plus", `Zoom on (${input.region})`];
		case "mouse_move":
			return ["fa-arrow-pointer", `Mouse${at}`];
		case "left_click":
			return ["fa-computer-mouse", `Left click${at}`];
		case "right_click":
			return ["fa-computer-mouse", `Right click${at}`];
		case "middle_click":
			return ["fa-computer-mouse", `Middle click${at}`];
		case "double_click":
			return ["fa-computer-mouse", `Double click${at}`];
		case "triple_click":
			return ["fa-computer-mouse", `Triple click${at}`];
		case "left_click_drag":
			return ["fa-hand-pointer", `Drag to (${input.coordinate})`];
		case "left_mouse_down":
			return ["fa-computer-mouse", "Mouse button down"];
		case "left_mouse_up":
			return ["fa-computer-mouse", "Mouse button up"];
		case "cursor_position":
			return ["fa-arrow-pointer", "Cursor position"];
		case "type":
			return ["fa-keyboard", "Type text"];
		case "key":
			return ["fa-keyboard", `Key press: ${input.text}` + (input.repeat > 1 ? ` (x${input.repeat})` : "")];
		case "hold_key":
			return ["fa-keyboard", `Hold key: ${input.text}`];
		case "wait":
			return ["fa-hourglass-half", "Waiting"];
		default:
			return ["fa-screwdriver-wrench", "Use the system"];
	}
}

function displayAssistantContent(content)
{
	for(const block of content)
	{
		if(block.type == "text")
		{
			addDisplayItem("assistant", "fa-robot", block.text);
		}
		else if(block.type == "thinking")
		{
			// Thinking text is empty unless the block carries a progress note
			if(block.thinking)
				addDisplayItem("assistant", "fa-brain", block.thinking, true);
		}
		else if(block.type == "tool_use")
		{
			var [icon, text] = describeToolUse(block);
			addDisplayItem("assistant", icon, text, true);
		}
	}
}

function buildRequest()
{
	var dc = get(displayConfig);
	var model = currentModel();
	// CheerpX does not handle wheel events, so scrolling would silently do nothing. With the
	// member disabled the model falls back to the keyboard, such as Page_Up and Page_Down.
	var computerTool = { type: "computer_toolset_20260801", configs: { scroll: { enabled: false } } };
	var tool = dc ? computerTool : { type: "bash_20250124", name: "bash" };
	return {
		model: model.id,
		// Streaming avoids HTTP timeouts on long turns, so we can afford a generous cap
		max_tokens: 64000,
		system: SYSTEM_PROMPT,
		messages: messages,
		tools: [tool],
		// "updates" returns short progress notes between tool calls and keeps the reasoning
		// itself hidden. Without it, the notes come back as empty thinking blocks.
		thinking: { type: "adaptive", display: "updates" },
		output_config: { effort: model.effort },
		// Cache the conversation so far, every turn resends it
		cache_control: { type: "ephemeral" },
		// Clear old tool results (mostly screenshots) on the server once the conversation grows.
		// We keep 10 recent results since a single batch of clicks and keys can easily produce
		// more than the default 3, and that would drop the last screenshot. Clearing invalidates
		// the cache, so make sure each clear is worth it.
		context_management: { edits: [{
			type: "clear_tool_uses_20250919",
			trigger: { type: "input_tokens", value: 60000 },
			keep: { type: "tool_uses", value: 10 },
			clear_at_least: { type: "input_tokens", value: 20000 },
		}]},
		betas: BETAS,
	};
}

async function runTools(toolUses, handleTool, skipAll)
{
	var results = [];
	var failed = skipAll;
	for(const block of toolUses)
	{
		var result = { type: "tool_result", tool_use_id: block.id };
		// Every result for a toolset call must echo the toolset name
		if(block.toolset_name)
			result.toolset_name = block.toolset_name;
		if(failed || stopFlag)
		{
			result.is_error = true;
			result.content = stopFlag ? "Not executed: the user stopped the AI." : SKIPPED_ACTION;
			results.push(result);
			continue;
		}
		var response = await handleTool(block);
		if(response instanceof Error)
		{
			console.warn(`Tool error: ${response.message}`);
			result.is_error = true;
			result.content = response.message;
			// Batched actions build on each other, stop at the first failure
			failed = true;
		}
		else
		{
			result.content = response == null ? "OK" : response;
		}
		results.push(result);
	}
	return results;
}

async function runConversation(handleTool)
{
	aiActivity.set(true);
	try
	{
		while(!stopFlag)
		{
			currentStream = client.beta.messages.stream(buildRequest());
			const response = await currentStream.finalMessage();
			currentStream = null;
			if(response.stop_reason == "refusal")
			{
				// Partial output of a refused response must be discarded, not echoed back. The
				// refused prompt stays in the history though, so the next one would likely be
				// refused as well.
				var text = "Claude declined this request. Clear the conversation to start over.";
				if(response.stop_details && response.stop_details.explanation)
					text += "\n" + response.stop_details.explanation;
				addDisplayItem("error", "fa-ban", text);
				tryPlausible("ClaudeAI Refusal");
				return;
			}
			var content = response.content;
			messages.push({role: "assistant", content: content});
			displayAssistantContent(content);
			var toolUses = content.filter((block) => block.type == "tool_use");
			if(toolUses.length == 0)
			{
				if(response.stop_reason == "end_turn")
					tryPlausible("ClaudeAI Success");
				else if(response.stop_reason == "max_tokens")
					addDisplayItem("error", "fa-triangle-exclamation", "The response was cut off");
				return;
			}
			// Every tool call needs a result in the next request, even when we do not run it
			var results = await runTools(toolUses, handleTool, response.stop_reason != "tool_use");
			messages.push({role: "user", content: results});
		}
	}
	catch(e)
	{
		currentStream = null;
		if(e instanceof Anthropic.APIUserAbortError)
			return;
		tryPlausible("ClaudeAI Error");
		if(e instanceof Anthropic.AuthenticationError)
		{
			addDisplayItem("error", "fa-triangle-exclamation", "Invalid API key");
			clearApiKey();
		}
		else
		{
			var message = e.error && e.error.error && e.error.error.message ? e.error.error.message : e.message;
			addDisplayItem("error", "fa-triangle-exclamation", message);
		}
	}
	finally
	{
		aiActivity.set(false);
	}
}

export function addMessage(text, handleTool)
{
	messages.push({role: "user", content: text});
	conversationStarted.set(true);
	addDisplayItem("user", "fa-user", text);
	runConversation(handleTool);
	tryPlausible("ClaudeAI Use");
}

export function clearMessageHistory() {
	messages.length = 0;
	conversationStarted.set(false);
	displayItems.length = 0;
	messageList.set(displayItems);
	cursorPos = null;
	lastScreenshot = null;
}

export function forceStop() {
	stopFlag = true;
	// Abort the request in flight, a long turn could otherwise take minutes to complete
	if(currentStream)
		currentStream.abort();
	return new Promise((resolve) => {
		const unsubscribe = aiActivity.subscribe((value) => {
			if (!value) {
				unsubscribe();
				stopFlag = false;
				resolve();
			}
		});
	});
}

async function yieldHelper(timeout)
{
	return new Promise(function(f2, r2)
	{
		setTimeout(f2, timeout);
	});
}

async function kmsSendChar(textArea, charStr)
{
	textArea.value = "_" + charStr;
	var ke = new KeyboardEvent("keydown");
	textArea.dispatchEvent(ke);
	var ke = new KeyboardEvent("keyup");
	textArea.dispatchEvent(ke);
	await yieldHelper(0);
}

async function kmsSendKeyCode(textArea, type, keyCode)
{
	textArea.dispatchEvent(new KeyboardEvent(type, {keyCode: keyCode}));
	await yieldHelper(0);
}

function getKmsInputElement()
{
	// Find the CheerpX textare, it's attached to the body element
	for(const node of document.body.children)
	{
		if(node.tagName == "TEXTAREA")
			return node;
	}
	return null;
}

const modifierKeyCodes = {
	shift: 0x10,
	ctrl: 0x11,
	control: 0x11,
	alt: 0x12,
	super: 0x5b,
	meta: 0x5b,
	cmd: 0x5b,
	win: 0x5b,
};

// X keysym names, as used by the model, to DOM key codes
const namedKeyCodes = {
	BackSpace: 0x08,
	Tab: 0x09,
	Escape: 0x1b,
	Prior: 0x21,
	Page_Up: 0x21,
	Next: 0x22,
	Page_Down: 0x22,
	End: 0x23,
	Home: 0x24,
	Left: 0x25,
	Up: 0x26,
	Right: 0x27,
	Down: 0x28,
	Insert: 0x2d,
	Delete: 0x2e,
	F1: 0x70, F2: 0x71, F3: 0x72, F4: 0x73, F5: 0x74, F6: 0x75,
	F7: 0x76, F8: 0x77, F9: 0x78, F10: 0x79, F11: 0x7a, F12: 0x7b,
};

const namedChars = {
	Return: "\n",
	Enter: "\n",
	KP_Enter: "\n",
	space: " ",
};

// Parse the modifiers that can accompany mouse actions, such as "ctrl+shift"
function parseModifiers(text)
{
	var modifiers = [];
	if(!text)
		return modifiers;
	for(const mod of text.split("+"))
	{
		var keyCode = modifierKeyCodes[mod.toLowerCase()];
		if(keyCode === undefined)
			return new Error(`Error: Invalid modifier '${mod}'`);
		modifiers.push(keyCode);
	}
	return modifiers;
}

// Parse a key combination such as "ctrl+shift+t", modifiers in any order
function parseKeyCombo(combo)
{
	if(typeof combo != "string" || combo.length == 0)
		return new Error("Error: Missing key");
	// Split on "+" while keeping a literal "+" as the final key, as in "ctrl++"
	var parts = combo.endsWith("++") ? combo.slice(0, -2).split("+").concat(["+"]) : combo.split("+");
	var key = parts.pop();
	var modifiers = [];
	for(const mod of parts)
	{
		var keyCode = modifierKeyCodes[mod.toLowerCase()];
		if(keyCode === undefined)
			return new Error(`Error: Invalid modifier '${mod}' in '${combo}'`);
		modifiers.push(keyCode);
	}
	// A bare modifier is a valid key too
	var modKeyCode = modifierKeyCodes[key.toLowerCase()];
	if(modKeyCode !== undefined)
		return {modifiers: modifiers, keyCode: modKeyCode};
	if(key.length == 1)
		return {modifiers: modifiers, char: key};
	if(namedChars[key] !== undefined)
		return {modifiers: modifiers, char: namedChars[key]};
	if(namedKeyCodes[key] !== undefined)
		return {modifiers: modifiers, keyCode: namedKeyCodes[key]};
	// TODO: Support more keys
	return new Error(`Error: Invalid key '${key}' in '${combo}'`);
}

async function pressModifiers(textArea, modifiers)
{
	for(const keyCode of modifiers)
		await kmsSendKeyCode(textArea, "keydown", keyCode);
}

async function releaseModifiers(textArea, modifiers)
{
	for(var i=modifiers.length-1;i>=0;i--)
		await kmsSendKeyCode(textArea, "keyup", modifiers[i]);
}

// Press a parsed key, holding it for the given time. Chars go through the textarea value,
// which is how CheerpX receives text, so they cannot be held.
async function pressKey(textArea, parsed, holdMs)
{
	await pressModifiers(textArea, parsed.modifiers);
	if(parsed.char !== undefined)
	{
		await kmsSendChar(textArea, parsed.char);
	}
	else
	{
		await kmsSendKeyCode(textArea, "keydown", parsed.keyCode);
		if(holdMs)
			await yieldHelper(holdMs);
		await kmsSendKeyCode(textArea, "keyup", parsed.keyCode);
	}
	await releaseModifiers(textArea, parsed.modifiers);
}

function checkCoordinate(coord, dc)
{
	if(!Array.isArray(coord) || coord.length != 2 || typeof coord[0] != "number" || typeof coord[1] != "number")
		return new Error("Error: Invalid coordinate, expected [x, y]");
	if(coord[0] < 0 || coord[1] < 0 || coord[0] >= dc.width || coord[1] >= dc.height)
		return new Error(`Error: Coordinate (${coord[0]}, ${coord[1]}) is outside the ${dc.width}x${dc.height} screen`);
	return null;
}

// Resolve the target of a pointer action: the given coordinate, or the last known position
function resolveCoordinate(coord, dc)
{
	if(coord === undefined || coord === null)
	{
		if(cursorPos == null)
			return new Error("Error: Cursor position is unknown, pass a coordinate");
		return cursorPos;
	}
	var err = checkCoordinate(coord, dc);
	return err ? err : coord;
}

function mouseEventInit(coord, button)
{
	var dc = get(displayConfig);
	var display = document.getElementById("display");
	var clientRect = display.getBoundingClientRect();
	return { clientX: coord[0] / dc.mouseMult + clientRect.left, clientY: coord[1] / dc.mouseMult + clientRect.top, button: button };
}

function dispatchMouse(type, coord, button)
{
	var display = document.getElementById("display");
	display.dispatchEvent(new MouseEvent(type, mouseEventInit(coord, button)));
	if(type == "mousemove")
		cursorPos = coord;
}

async function clickAt(coord, button, count)
{
	dispatchMouse("mousemove", coord, 0);
	for(var i=0;i<count;i++)
	{
		if(i > 0)
		{
			// Same as below, but between clicks. Still well under the usual X double click interval.
			await yieldHelper(60);
		}
		dispatchMouse("mousedown", coord, button);
		// This delay prevent X11 logic from debouncing the mouseup
		await yieldHelper(60);
		dispatchMouse("mouseup", coord, button);
	}
}

// Draw a region of the display, in screenshot coordinates, scaled to the given size
function captureRegion(x0, y0, x1, y1, width, height)
{
	var display = document.getElementById("display");
	var dc = get(displayConfig);
	if(screenshotCanvas == null)
	{
		screenshotCanvas = document.createElement("canvas");
		screenshotCtx = screenshotCanvas.getContext("2d");
	}
	if(screenshotCanvas.width != width || screenshotCanvas.height != height)
	{
		screenshotCanvas.width = width;
		screenshotCanvas.height = height;
	}
	// The display canvas is at the internal resolution, which is larger than or equal to the screenshot one
	var scaleX = display.width / dc.width;
	var scaleY = display.height / dc.height;
	screenshotCtx.drawImage(display, x0 * scaleX, y0 * scaleY, (x1 - x0) * scaleX, (y1 - y0) * scaleY, 0, 0, width, height);
	return screenshotCanvas.toDataURL("image/png");
}

function imageContent(dataUrl)
{
	// Remove prefix from the encoded data
	var data = dataUrl.substring("data:image/png;base64,".length);
	return [ { type: "image", source: { type: "base64", media_type: "image/png", data: data } } ];
}

async function handleComputerTool(name, input)
{
	var dc = get(displayConfig);
	var textArea = getKmsInputElement();
	switch(name)
	{
		case "screenshot":
		{
			// Insert a 3 seconds delay unconditionally, the reference implementation uses 2
			await yieldHelper(3000);
			var delayCount = 0;
			while(1)
			{
				// Resize to the screenshot size computed in WebVM.svelte, which is within the model limits
				var dataUrl = captureRegion(0, 0, dc.width, dc.height, dc.width, dc.height);
				// Older models tended to poll the screen while waiting for something to happen
				// TODO: Defensive check, validate if it is still needed with the toolset and remove
				if(dataUrl == lastScreenshot && delayCount < 3)
				{
					console.warn("Identical screenshot, rate limiting");
					delayCount++;
					// Wait some time and retry
					await yieldHelper(5000);
					continue;
				}
				lastScreenshot = dataUrl;
				return imageContent(dataUrl);
			}
		}
		case "zoom":
		{
			var region = input.region;
			if(!Array.isArray(region) || region.length != 4)
				return new Error("Error: Invalid region, expected [x0, y0, x1, y1]");
			var [x0, y0, x1, y1] = region.map(Number);
			x0 = Math.max(0, x0);
			y0 = Math.max(0, y0);
			x1 = Math.min(dc.width, x1);
			y1 = Math.min(dc.height, y1);
			if(!(x1 > x0 && y1 > y0))
				return new Error("Error: Empty zoom region");
			// Fit the region within the usual screenshot size, preserving the aspect ratio
			var scale = Math.min(dc.width / (x1 - x0), dc.height / (y1 - y0));
			var w = Math.max(1, Math.round((x1 - x0) * scale));
			var h = Math.max(1, Math.round((y1 - y0) * scale));
			return imageContent(captureRegion(x0, y0, x1, y1, w, h));
		}
		case "mouse_move":
		{
			var coord = resolveCoordinate(input.coordinate ?? [], dc);
			if(coord instanceof Error)
				return coord;
			dispatchMouse("mousemove", coord, 0);
			return null;
		}
		case "left_click":
		case "right_click":
		case "middle_click":
		case "double_click":
		case "triple_click":
		{
			var coord = resolveCoordinate(input.coordinate, dc);
			if(coord instanceof Error)
				return coord;
			var modifiers = parseModifiers(input.text);
			if(modifiers instanceof Error)
				return modifiers;
			var button = name == "right_click" ? 2 : name == "middle_click" ? 1 : 0;
			var count = name == "double_click" ? 2 : name == "triple_click" ? 3 : 1;
			await pressModifiers(textArea, modifiers);
			await clickAt(coord, button, count);
			await releaseModifiers(textArea, modifiers);
			return null;
		}
		case "left_click_drag":
		{
			var start = resolveCoordinate(input.start_coordinate ?? [], dc);
			if(start instanceof Error)
				return start;
			var end = resolveCoordinate(input.coordinate ?? [], dc);
			if(end instanceof Error)
				return end;
			var modifiers = parseModifiers(input.text);
			if(modifiers instanceof Error)
				return modifiers;
			await pressModifiers(textArea, modifiers);
			dispatchMouse("mousemove", start, 0);
			dispatchMouse("mousedown", start, 0);
			// Move in steps, some applications ignore a drag that jumps straight to the target
			var steps = 10;
			for(var i=1;i<=steps;i++)
			{
				await yieldHelper(20);
				var x = Math.round(start[0] + (end[0] - start[0]) * i / steps);
				var y = Math.round(start[1] + (end[1] - start[1]) * i / steps);
				dispatchMouse("mousemove", [x, y], 0);
			}
			// Same debouncing concern as for clicks
			await yieldHelper(60);
			dispatchMouse("mouseup", end, 0);
			await releaseModifiers(textArea, modifiers);
			return null;
		}
		case "left_mouse_down":
		case "left_mouse_up":
		{
			if(cursorPos == null)
				return new Error("Error: Cursor position is unknown, use mouse_move first");
			dispatchMouse(name == "left_mouse_down" ? "mousedown" : "mouseup", cursorPos, 0);
			return null;
		}
		case "cursor_position":
		{
			if(cursorPos == null)
				return new Error("Error: Cursor position is unknown, use mouse_move first");
			return `[${cursorPos[0]}, ${cursorPos[1]}]`;
		}
		case "type":
		{
			var str = input.text;
			if(typeof str != "string")
				return new Error("Error: Missing text");
			for(var i=0;i<str.length;i++)
				await kmsSendChar(textArea, str[i]);
			return null;
		}
		case "key":
		{
			var parsed = parseKeyCombo(input.text);
			if(parsed instanceof Error)
				return parsed;
			var repeat = Math.max(1, Math.min(100, Math.round(Number(input.repeat) || 1)));
			for(var i=0;i<repeat;i++)
				await pressKey(textArea, parsed, 0);
			return null;
		}
		case "hold_key":
		{
			var parsed = parseKeyCombo(input.text);
			if(parsed instanceof Error)
				return parsed;
			var duration = Math.max(0, Math.min(300, Number(input.duration) || 0));
			if(parsed.char !== undefined)
			{
				// Text goes through the textarea value, so we can only hold the modifiers
				await pressModifiers(textArea, parsed.modifiers);
				await kmsSendChar(textArea, parsed.char);
				await yieldHelper(duration * 1000);
				await releaseModifiers(textArea, parsed.modifiers);
			}
			else
			{
				await pressKey(textArea, parsed, duration * 1000);
			}
			return null;
		}
		case "wait":
		{
			var duration = Math.max(0, Math.min(300, Number(input.duration) || 0));
			// Wait 2x what the machine expects to compensate for virtualization slowdown
			await yieldHelper(duration * 2 * 1000);
			return null;
		}
		default:
			return new Error(`Error: Unsupported action '${name}'`);
	}
}

async function handleBashTool(input, term)
{
	if(input.restart)
		return new Error("Error: Restarting the shell is not supported");
	if(typeof input.command != "string")
		return new Error("Error: Missing command");
	var sentinel = "# End of AI command";
	var buffer = term.buffer.active;
	// Get the current cursor position
	var marker = term.registerMarker();
	var startLine = marker.line;
	marker.dispose();
	var ret = new Promise(function(f, r)
	{
		var callbackDisposer = term.onWriteParsed(function()
		{
			var curLength = buffer.length;
			// Accumulate the output and see if the sentinel has been printed
			var output = "";
			for(var i=startLine + 1;i<curLength;i++)
			{
				var curLine = buffer.getLine(i).translateToString(true, 0, term.cols);
				if(curLine.indexOf(sentinel) >= 0)
				{
					// We are done, cleanup and return
					callbackDisposer.dispose();
					return f(output);
				}
				output += curLine + "\n";
			}
		});
	});
	term.input(input.command);
	term.input("\n");
	term.input(sentinel);
	term.input("\n");
	return ret;
}

// Run a single tool_use block. Returns null for a plain success, the result content, or an Error.
export async function handleToolImpl(block, term)
{
	var input = block.input || {};
	if(block.name == "bash")
		return await handleBashTool(input, term);
	if(block.toolset_name == "computer")
	{
		if(get(displayConfig) == null)
			return new Error("Error: The display is not available");
		var ret = await handleComputerTool(block.name, input);
		// The model may batch several actions in one turn. They used to be separated by a full
		// model round trip, so give the emulated X server time to catch up before the next one.
		// 500ms is a first guess, not a measured value.
		if(block.name != "screenshot" && block.name != "zoom" && !(ret instanceof Error))
			await yieldHelper(500);
		return ret;
	}
	// We can get there due to model hallucinations
	return new Error(`Error: Unknown tool '${block.name}'`);
}

function initialize()
{
	var savedModel = localStorage.getItem("anthropic-model");
	if(MODELS[savedModel])
		selectedModel.set(savedModel);
	var savedApiKey = localStorage.getItem("anthropic-api-key");
	if(savedApiKey)
		setApiKey(savedApiKey);
}

export const apiState = writable("KEY_REQUIRED");
export const messageList = writable(displayItems);
export const currentMessage = writable("");
export const displayConfig = writable(null);
export const selectedModel = writable(DEFAULT_MODEL);
// Tracks the API history, not the panel, which also shows key notes and errors
export const conversationStarted = writable(false);

if(browser)
	initialize();
