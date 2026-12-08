<script>
	import { apiState, selectedModel, setModel, conversationStarted, setApiKey, checkApiKey, addMessage, clearMessageHistory, forceStop, messageList, currentMessage } from '$lib/anthropic.js';
	import { tick } from 'svelte';
	import { get } from 'svelte/store';
	import PanelButton from './PanelButton.svelte';
	import SmallButton from './SmallButton.svelte';
	import { aiActivity } from './activities.js';
	import html2canvas from 'html2canvas-pro';
	export let handleTool;
	let stopRequested = false;
	const modelOptions = [
		{ key: "sonnet", text: "Sonnet", tooltip: "Claude Sonnet 5.5: faster and cheaper" },
		{ key: "opus", text: "Opus", tooltip: "Claude Opus 5.5: more capable, twice the cost" },
	];
	function handleKeyEnter(e)
	{
		if(e.key != "Enter")
			return;
		// Setting the key swaps in the prompt textarea and focuses it before the default
		// action runs, so the newline would end up in the prompt
		e.preventDefault();
		var value = e.target.value;
		if(value == "")
			return;
		setApiKey(value);
		checkApiKey();
	}
	function handleMessage(e)
	{
		if(e.key != "Enter")
			return;
		e.preventDefault();
		var textArea = e.target;
		var value = textArea.value;
		if(value == "")
			return;
		textArea.style.height = "unset";
		// Reset the textarea
		currentMessage.set("");
		addMessage(value, handleTool);
	}
	function handleResize(e)
	{
		var textArea = e.target;
		textArea.style.height = textArea.scrollHeight + "px";
	}
	async function scrollToBottom(node)
	{
		await tick();
		node.scrollTop = node.scrollHeight;
		if (!get(aiActivity)) {
			document.getElementById("ai-input").focus();
		}
	}
	function scrollMessage(node, messageList)
	{
		// Make sure the messages are always scrolled to the bottom
		scrollToBottom(node);
		return {
			update(messageList) {
				scrollToBottom(node);
			}
		}
	}
	async function handleStop() {
		stopRequested = true;
		await forceStop();
		stopRequested = false;
	}

	async function handleDownload() {
		const messageListElement = document.getElementById('message-list');
		// Temporarily add padding and background for the list
		messageListElement.classList.add("p-1");
		const canvas = await html2canvas(messageListElement);
		messageListElement.classList.remove("p-1");
		const link = document.createElement('a');
		link.href = canvas.toDataURL('image/png');
		link.download = 'WebVM_Claude.png';
		link.click();
	}
</script>
<h1 class="text-lg font-bold">Claude AI Integration</h1>
<p>WebVM is integrated with Claude by Anthropic AI. You can prompt the AI to control the system.</p>
<p>You need to provide your API key. The key is only saved locally to your browser.</p>
<div class="flex grow flex-col overflow-y-hidden gap-2">
	<p class="flex flex-row gap-2">
		<span class="mr-auto flex items-center">Model</span>
		<!-- Once the conversation starts the selected model stays highlighted, so it is clear
		     which one is answering -->
		{#each modelOptions as option}
			<SmallButton buttonText={option.text}
				buttonTooltip={$conversationStarted ? "Clear the conversation history to change model" : option.tooltip}
				bgColor={$selectedModel == option.key ? "bg-neutral-500" : $conversationStarted ? "bg-neutral-700 opacity-50" : "bg-neutral-700"}
				clickHandler={$conversationStarted ? null : () => setModel(option.key)}></SmallButton>
		{/each}
	</p>
	<p class="flex flex-row gap-2">
		<span class="mr-auto flex items-center">Conversation history</span>
		<SmallButton buttonIcon="fa-solid fa-download" clickHandler={handleDownload} buttonTooltip="Save conversation as image"></SmallButton>
		<SmallButton buttonIcon="fa-solid fa-trash-can" clickHandler={clearMessageHistory} buttonTooltip="Clear conversation history"></SmallButton>
	</p>
	<div class="flex grow overflow-y-scroll scrollbar" use:scrollMessage={$messageList}>
		<div class="h-full w-full">
			<div class="w-full min-h-full flex flex-col gap-2 justify-end bg-neutral-600" id="message-list">
				{#each $messageList as item}
					<p class="{item.role == 'error' ? 'bg-red-900' : item.role == 'info' ? 'bg-green-900' : 'bg-neutral-700'} p-2 rounded-md whitespace-pre-wrap" class:italic={item.isAction}><i class='fas {item.icon} w-6 mr-2 text-center'></i>{item.text}</p>
				{/each}
			</div>
		</div>
	</div>
</div>
{#if $apiState == "KEY_REQUIRED"}
	<textarea class="bg-neutral-700 p-2 rounded-md placeholder-gray-400 resize-none shrink-0" placeholder="Insert your Claude API Key" rows="1" on:keydown={handleKeyEnter} on:input={handleResize} id="ai-input"/>
{:else if $aiActivity}
	{#if stopRequested }
		<PanelButton buttonIcon="fa-solid fa-hand" buttonText="Stopping...">
		</PanelButton>
	{:else}
		<PanelButton buttonIcon="fa-solid fa-hand" clickHandler={handleStop} buttonText="Stop">
		</PanelButton>
	{/if}
{:else}
	<textarea class="bg-neutral-700 p-2 rounded-md placeholder-gray-400 resize-none shrink-0" placeholder={handleTool === null ? "Waiting for system initialization..." : "Prompt..."} rows="1" on:keydown={handleMessage} on:input={handleResize} bind:value={$currentMessage} id="ai-input" disabled={handleTool === null}/>
{/if}
