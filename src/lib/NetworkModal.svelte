<script>
	import { browser } from '$app/environment'
	import { networkData, declineNetwork } from '$lib/network.js'
	import { tryPlausible } from '$lib/plausible.js'
	import PanelButton from './PanelButton.svelte';
	import BrowserPodButton from './BrowserPodButton.svelte';
	var networkNeeded = networkData.networkNeeded;
	var activeBackend = networkData.activeBackend;

	const hideKey = "network-prompt-hidden";
	let dontShowAgain = browser && localStorage[hideKey] === "true";
	$: if(browser) localStorage[hideKey] = dontShowAgain.toString();
	let visible = false;
	// NOTE: A function, so that ticking the checkbox does not run this again
	$: if($networkNeeded)
		prompt();
	$: if($activeBackend !== null)
		visible = false;

	// The VM's sockets wait for the user to answer, so with the prompt hidden they are refused straight away
	function prompt()
	{
		if(dontShowAgain)
			declineNetwork();
		else
		{
			visible = true;
			tryPlausible("Network dialog shown");
		}
	}
	function handleNotNow()
	{
		visible = false;
		tryPlausible("Network dialog Not now");
		declineNetwork();
	}
</script>
{#if visible}
	<div class="absolute top-0 bottom-0 left-0 right-0 z-20 flex items-center justify-center bg-neutral-900/50">
		<div class="flex flex-col gap-5 w-96 m-4 p-6 rounded-md shadow-md shadow-neutral-900 bg-neutral-600 text-gray-100">
			<h1 class="text-lg font-bold">Networking</h1>
			<div class="flex flex-col gap-2">
				<p>A program is trying to connect to the Internet. WebVM can connect to the Internet via a BrowserPod Edge account.</p>
				<p>A <b>Free</b> account gives you access to package managers and GitHub. Upgrade to a <b>Pro</b> account for full Internet access.</p>
				<p>See the <i>Networking</i> panel in the sidebar for other options.</p>
			</div>
			<BrowserPodButton/>
			<PanelButton buttonIcon="fa-regular fa-circle-xmark" clickHandler={handleNotNow} buttonText="Not now"/>
			<label class="flex flex-row items-center gap-2 text-sm">
				<input type="checkbox" bind:checked={dontShowAgain}/>
				Don't show again
			</label>
		</div>
	</div>
{/if}
