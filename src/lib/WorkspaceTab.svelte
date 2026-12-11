<script>
	import { onMount, createEventDispatcher } from 'svelte';
	import PanelButton from './PanelButton.svelte';
	import SmallButton from './SmallButton.svelte';
	import { EXPORT_DIR } from './workspace-config.js';
	import {
		workspace,
		importFiles,
		saveSnippet,
		exportPath,
		storageStatus,
		requestPersistence,
		formatBytes,
	} from './workspace.js';

	const dispatch = createEventDispatcher();
	const modeLabels = {
		cloud: 'cloud image (streamed) + IndexedDB overlay',
		bytes: 'local ext2 image + IndexedDB overlay',
		github: 'GitHub Pages image + IndexedDB overlay',
	};

	let busy = false;
	let message = '';
	let messageError = false;
	let usage = null;
	let quota = null;
	let persisted = false;
	let resetState = 'START';
	let snippetName = 'snippet.txt';
	let snippetText = '';
	let exportFile = '/home/user/notes.txt';
	let exportFolder = '/home/user/project';
	let fileInput;

	const ready = () => $workspace.ready;

	function notify(text, isError = false) {
		message = text;
		messageError = isError;
	}

	async function refreshStorage() {
		try {
			({ usage, quota, persisted } = await storageStatus());
		} catch {
			// storage APIs are optional; the panel still works without them
		}
	}

	async function withBusy(fn) {
		busy = true;
		notify('Working...');
		try {
			await fn();
		} catch (e) {
			notify(e.message || String(e), true);
		} finally {
			busy = false;
			refreshStorage();
		}
	}

	function handleUpload(event) {
		const files = Array.from(event.target.files || []);
		event.target.value = '';
		if (!files.length) return;
		withBusy(async () => {
			const names = await importFiles(files);
			notify(`Imported ${names.length} file(s) into /home/user: ${names.join(', ')}`);
		});
	}

	function handleDrop(event) {
		const files = Array.from(event.dataTransfer?.files || []);
		if (!files.length) return;
		withBusy(async () => {
			const names = await importFiles(files);
			notify(`Imported ${names.length} file(s) into /home/user: ${names.join(', ')}`);
		});
	}

	function handleSnippet() {
		if (snippetText.trim() === '') return notify('Paste some text first', true);
		withBusy(async () => {
			const name = await saveSnippet(snippetName, snippetText);
			notify(`Saved /home/user/${name}${name.endsWith('.sh') ? ' (run: sh ' + name + ')' : ''}`);
		});
	}

	function handleExportFile() {
		withBusy(async () => {
			const name = await exportPath(exportFile, false);
			notify(`Downloaded ${name}`);
		});
	}

	function handleExportFolder() {
		withBusy(async () => {
			const name = await exportPath(exportFolder, true);
			notify(`Downloaded ${name}`);
		});
	}

	function handleKeepData() {
		withBusy(async () => {
			persisted = await requestPersistence();
			notify(persisted ? 'The browser will keep this VM data' : 'Request denied, data may be evicted', !persisted);
		});
	}

	function handleReset() {
		if (resetState === 'START') return (resetState = 'CONFIRM');
		if (resetState !== 'CONFIRM') return;
		resetState = 'RESETTING';
		dispatch('reset');
	}

	onMount(refreshStorage);
</script>

<div
	class="flex flex-col gap-2"
	role="group"
	aria-label="Workspace"
	on:dragover|preventDefault
	on:drop|preventDefault={handleDrop}
>
	<h1 class="text-lg font-bold">Workspace</h1>

	<p class="text-sm">
		<span class="font-bold">Persistence: </span>
		{modeLabels[$workspace.diskImageType] || 'waiting for the VM'}
	</p>
	<p class="text-sm">
		<span class="font-bold">Storage: </span>
		{usage === null ? 'unknown' : `${formatBytes(usage)} used of ${formatBytes(quota)}`}
		{#if !persisted}
			<SmallButton
				buttonIcon="fa-solid fa-shield-halved"
				buttonText="Keep data"
				buttonTooltip="Ask the browser not to evict VM data"
				clickHandler={busy || !ready() ? null : handleKeepData}
			/>
		{/if}
	</p>

	<div class="flex flex-col gap-1">
		<span class="font-bold text-sm">Import</span>
		<input
			bind:this={fileInput}
			class="hidden"
			type="file"
			multiple
			on:change={handleUpload}
			aria-label="Files to import"
		/>
		<PanelButton
			buttonIcon="fa-solid fa-upload"
			buttonText="Upload files"
			buttonTooltip="Copies into /home/user, or drop files on this panel"
			clickHandler={busy || !ready() ? null : () => fileInput.click()}
		/>
	</div>

	<div class="flex flex-col gap-1">
		<label class="font-bold text-sm" for="snippet-name">Snippet</label>
		<input
			id="snippet-name"
			class="text-sm p-1 rounded bg-neutral-700 text-gray-100"
			bind:value={snippetName}
			aria-label="Snippet file name"
		/>
		<textarea
			class="text-sm p-1 rounded bg-neutral-700 text-gray-100 h-24 font-mono"
			bind:value={snippetText}
			placeholder="Paste code here"
			aria-label="Snippet contents"
		></textarea>
		<div class="flex flex-row gap-1">
			<SmallButton
				buttonIcon="fa-solid fa-floppy-disk"
				buttonText="Save to /home/user"
				clickHandler={busy || !ready() ? null : handleSnippet}
			/>
			<SmallButton
				buttonIcon="fa-solid fa-clipboard"
				buttonText="Copy"
				buttonTooltip="Copy the snippet to the Windows clipboard"
				clickHandler={() => navigator.clipboard?.writeText(snippetText).catch(() => notify('Clipboard blocked', true))}
			/>
		</div>
	</div>

	<div class="flex flex-col gap-1">
		<span class="font-bold text-sm">Export</span>
		<input
			class="text-sm p-1 rounded bg-neutral-700 text-gray-100"
			bind:value={exportFile}
			aria-label="VM file path to download"
		/>
		<SmallButton
			buttonIcon="fa-solid fa-download"
			buttonText="Download file"
			clickHandler={busy || !ready() ? null : handleExportFile}
		/>
		<input
			class="text-sm p-1 rounded bg-neutral-700 text-gray-100"
			bind:value={exportFolder}
			aria-label="VM folder path to download as tar"
		/>
		<SmallButton
			buttonIcon="fa-solid fa-file-zipper"
			buttonText="Download folder (.tar)"
			clickHandler={busy || !ready() ? null : handleExportFolder}
		/>
	</div>

	{#if message}
		<p class="text-sm {messageError ? 'text-red-300' : 'text-green-300'}" role="status">{message}</p>
	{/if}

	<hr class="border-t border-solid border-gray-300" />
	<p class="text-sm">
		<span class="font-bold">Selective reset: </span>
		<SmallButton
			buttonIcon="fa-solid fa-trash-can"
			buttonText={resetState === 'START' ? 'Reset disk' : resetState === 'CONFIRM' ? 'Confirm?' : 'Resetting...'}
			bgColor={resetState === 'START' ? 'bg-neutral-700' : 'bg-red-900'}
			buttonTooltip="Deletes the IndexedDB overlay (all changes) and reloads"
			clickHandler={resetState === 'RESETTING' ? null : handleReset}
		/>
	</p>
	{#if resetState === 'CONFIRM'}
		<p class="text-sm"><span class="font-bold">Warning: </span>all VM changes are deleted and WebVM reloads</p>
	{/if}

	<p class="text-sm">Export folder inside the VM: <code>{EXPORT_DIR}</code></p>
</div>
