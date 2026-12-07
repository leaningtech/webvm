import { get, writable } from 'svelte/store';
import { browser } from '$app/environment'
import { aiActivity } from '$lib/activities.js'
import { tryPlausible } from '$lib/plausible.js';

import Anthropic from '@anthropic-ai/sdk';

var client = null;
// The conversation as sent to the API
var messages = [];
// What the panel shows, kept separately so errors never end up in the API history
var displayItems = [];
var stopFlag = false;
var currentStream = null;
var lastScreenshot = null;
var screenshotCanvas = null;
var screenshotCtx = null;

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

function addDisplayItem(role, icon, text, isAction)
{
	displayItems.push({role: role, icon: icon, text: text, isAction: !!isAction});
	messageList.set(displayItems);
}

function describeToolUse(block)
{
	var tool = block.input || {};
	if(tool.command)
		return ["fa-terminal", tool.command];
	var coords = tool.coordinate;
	switch(tool.action)
	{
		case "screenshot":
			return ["fa-desktop", "Screenshot"];
		case "mouse_move":
			return ["fa-mouse-pointer", `Mouse at (${coords[0]}, ${coords[1]})`];
		case "left_click":
			return ["fa-mouse-pointer", `Left click at (${coords[0]}, ${coords[1]})`];
		case "right_click":
			return ["fa-mouse-pointer", `Right click at (${coords[0]}, ${coords[1]})`];
		case "wait":
			return ["fa-hourglass-half", "Waiting"];
		case "key":
			return ["fa-keyboard", `Key press: ${tool.text}`];
		case "type":
			return ["fa-keyboard", "Type text"];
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
	var tool = dc ? { type: "computer_20250124", name: "computer", display_width_px: dc.width, display_height_px: dc.height, display_number: 1 } : { type: "bash_20250124", name: "bash" }
	return {
		model: 'claude-3-7-sonnet-20250219',
		max_tokens: 2048,
		system: "You are running on a virtualized machine. Wait some extra time after all operations to compensate for slowdown.",
		messages: messages,
		tools: [tool],
		tool_choice: {type: "auto", disable_parallel_tool_use: true},
		betas: ["computer-use-2025-01-24"],
	};
}

// Remove all the image payloads, we don't want to send them over and over again
function pruneScreenshots()
{
	for(const msg of messages)
	{
		if(!Array.isArray(msg.content))
			continue;
		for(const block of msg.content)
		{
			if(block.type == "tool_result" && Array.isArray(block.content) && block.content.length && block.content[0].type == "image")
				delete block.content;
		}
	}
}

async function runTools(toolUses, handleTool, skipAll)
{
	var results = [];
	for(const block of toolUses)
	{
		var result = { type: "tool_result", tool_use_id: block.id };
		if(skipAll || stopFlag)
		{
			result.is_error = true;
			result.content = stopFlag ? "Not executed: the user stopped the AI." : "Not executed";
			results.push(result);
			continue;
		}
		var response = await handleTool(block.input);
		if(response instanceof Error)
		{
			console.warn(`Tool error: ${response.message}`);
			result.is_error = true;
			result.content = response.message;
		}
		else if(response != null)
		{
			result.content = response;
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
			pruneScreenshots();
			messages.push({role: "assistant", content: response.content});
			displayAssistantContent(response.content);
			var toolUses = response.content.filter((block) => block.type == "tool_use");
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
	addDisplayItem("user", "fa-user", text);
	runConversation(handleTool);
	tryPlausible("ClaudeAI Use");
}

export function clearMessageHistory() {
	messages.length = 0;
	displayItems.length = 0;
	messageList.set(displayItems);
	lastScreenshot = null;
}

export function forceStop() {
	stopFlag = true;
	// Abort the request in flight instead of waiting for it to complete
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

export async function handleToolImpl(tool, term)
{
	if(tool.command)
	{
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
					var curLine = buffer.getLine(i).translateToString(true, 0, term.cols);;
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
		term.input(tool.command);
		term.input("\n");
		term.input(sentinel);
		term.input("\n");
		return ret;
	}
	else if(tool.action)
	{
		// Desktop control
		// TODO: We should have an explicit API to interact with CheerpX display
		switch(tool.action)
		{
			case "screenshot":
			{
				// Insert a 3 seconds delay unconditionally, the reference implementation uses 2
				await yieldHelper(3000);
				var delayCount = 0;
				var display = document.getElementById("display");
				var dc = get(displayConfig);
				if(screenshotCanvas == null)
				{
					screenshotCanvas = document.createElement("canvas");
					screenshotCtx = screenshotCanvas.getContext("2d");
				}
				if(screenshotCanvas.width != dc.width || screenshotCanvas.height != dc.height)
				{
					screenshotCanvas.width = dc.width;
					screenshotCanvas.height = dc.height;
				}
				while(1)
				{
					// Resize the canvas to a Claude compatible size
					screenshotCtx.drawImage(display, 0, 0, display.width, display.height, 0, 0, dc.width, dc.height);
					var dataUrl = screenshotCanvas.toDataURL("image/png");
					if(dataUrl == lastScreenshot)
					{
						// Delay at most 3 times
						if(delayCount < 3)
						{
							// TODO: Defensive message, validate and remove
							console.warn("Identical screenshot, rate limiting");
							delayCount++;
							// Wait some time and retry
							await yieldHelper(5000);
							continue;
						}
					}
					lastScreenshot = dataUrl;
					// Remove prefix from the encoded data
					dataUrl = dataUrl.substring("data:image/png;base64,".length);
					var imageSrc = { type: "base64", media_type: "image/png", data: dataUrl };
					var contentObj = { type: "image", source: imageSrc };
					return [ contentObj ];
				}
			}
			case "mouse_move":
			{
				var coords = tool.coordinate;
				var dc = get(displayConfig);
				var mouseX = coords[0] / dc.mouseMult;
				var mouseY = coords[1] / dc.mouseMult;
				var display = document.getElementById("display");
				var clientRect = display.getBoundingClientRect();
				var me = new MouseEvent('mousemove', { clientX: mouseX + clientRect.left, clientY: mouseY + clientRect.top });
				display.dispatchEvent(me);
				return null;
			}
			case "left_click":
			{
				var coords = tool.coordinate;
				var dc = get(displayConfig);
				var mouseX = coords[0] / dc.mouseMult;
				var mouseY = coords[1] / dc.mouseMult;
				var display = document.getElementById("display");
				var clientRect = display.getBoundingClientRect();
				var me = new MouseEvent('mousedown', { clientX: mouseX + clientRect.left, clientY: mouseY + clientRect.top, button: 0 });
				display.dispatchEvent(me);
				// This delay prevent X11 logic from debouncing the mouseup
				await yieldHelper(60)
				me = new MouseEvent('mouseup', { clientX: mouseX + clientRect.left, clientY: mouseY + clientRect.top, button: 0 });
				display.dispatchEvent(me);
				return null;
			}
			case "right_click":
			{
				var coords = tool.coordinate;
				var dc = get(displayConfig);
				var mouseX = coords[0] / dc.mouseMult;
				var mouseY = coords[1] / dc.mouseMult;
				var display = document.getElementById("display");
				var clientRect = display.getBoundingClientRect();
				var me = new MouseEvent('mousedown', { clientX: mouseX + clientRect.left, clientY: mouseY + clientRect.top, button: 2 });
				display.dispatchEvent(me);
				// This delay prevent X11 logic from debouncing the mouseup
				await yieldHelper(60)
				me = new MouseEvent('mouseup', { clientX: mouseX + clientRect.left, clientY: mouseY + clientRect.top, button: 2 });
				display.dispatchEvent(me);
				return null;
			}
			case "type":
			{
				var str = tool.text;
				return new Promise(async function(f, r)
				{
					var textArea = getKmsInputElement();
					for(var i=0;i<str.length;i++)
					{
						await kmsSendChar(textArea, str[i]);
					}
					f(null);
				});
			}
			case "key":
			{
				var textArea = getKmsInputElement();
				var key = tool.text;
				// Support arbitrary order of modifiers
				var isCtrl = false;
				var isAlt = false;
				var isShift = false;
				while(1)
				{
					if(key.startsWith("shift+"))
					{
						isShift = true;
						key = key.substr("shift+".length);
						var ke = new KeyboardEvent("keydown", {keyCode: 0x10});
						textArea.dispatchEvent(ke);
						await yieldHelper(0);
						continue;
					}
					else if(key.startsWith("ctrl+"))
					{
						isCtrl = true;
						key = key.substr("ctrl+".length);
						var ke = new KeyboardEvent("keydown", {keyCode: 0x11});
						textArea.dispatchEvent(ke);
						await yieldHelper(0);
						continue;
					}
					else if(key.startsWith("alt+"))
					{
						isAlt = true;
						key = key.substr("alt+".length);
						var ke = new KeyboardEvent("keydown", {keyCode: 0x12});
						textArea.dispatchEvent(ke);
						await yieldHelper(0);
						continue;
					}
					break;
				}
				var ret = null;
				// Dispatch single chars directly and parse the rest
				if(key.length == 1)
				{
					await kmsSendChar(textArea, key);
				}
				else
				{
					switch(tool.text)
					{
						case "Return":
							await kmsSendChar(textArea, "\n");
							break;
						case "Escape":
							var ke = new KeyboardEvent("keydown", {keyCode: 0x1b});
							textArea.dispatchEvent(ke);
							await yieldHelper(0);
							ke = new KeyboardEvent("keyup", {keyCode: 0x1b});
							textArea.dispatchEvent(ke);
							await yieldHelper(0);
							break;
						default:
							// TODO: Support more key combinations
							ret = new Error(`Error: Invalid key '${tool.text}'`);
					}
				}
				if(isShift)
				{
					var ke = new KeyboardEvent("keyup", {keyCode: 0x10});
					textArea.dispatchEvent(ke);
					await yieldHelper(0);
				}
				if(isCtrl)
				{
					var ke = new KeyboardEvent("keyup", {keyCode: 0x11});
					textArea.dispatchEvent(ke);
					await yieldHelper(0);
				}
				if(isAlt)
				{
					var ke = new KeyboardEvent("keyup", {keyCode: 0x12});
					textArea.dispatchEvent(ke);
					await yieldHelper(0);
				}
				return ret;
			}
			case "wait":
			{
				// Wait 2x what the machine expects to compensate for virtualization slowdown
				await yieldHelper(tool.duration * 2 * 1000);
				return null;
			}
			default:
			{
				break;
			}
		}
		return new Error("Error: Invalid action");
	}
	else
	{
		// We can get there due to model hallucinations
		return new Error("Error: Invalid tool syntax");
	}
}

function initialize()
{
	var savedApiKey = localStorage.getItem("anthropic-api-key");
	if(savedApiKey)
		setApiKey(savedApiKey);
}

export const apiState = writable("KEY_REQUIRED");
export const messageList = writable(displayItems);
export const currentMessage = writable("");
export const displayConfig = writable(null);

if(browser)
	initialize();
