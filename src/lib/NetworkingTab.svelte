<script>
	import { networkData, updateButtonData, connectTailscale, BROWSERPOD } from '$lib/network.js'
	import PanelButton from './PanelButton.svelte';
	import BrowserPodButton from './BrowserPodButton.svelte';
	var connectionState = networkData.connectionState;
	var exitNode = networkData.exitNode;
	var browserPodState = networkData.browserPodState;
	var activeBackend = networkData.activeBackend;

	// The VM keeps the sockets it opened on a backend, so switching to the other one needs a reload
	const switchTooltip = "Reload the page to switch";
	const enabledColor = "bg-neutral-700";
	const disabledColor = "bg-neutral-700 opacity-50 cursor-not-allowed";
	$: tailscaleDisabled = $activeBackend === BROWSERPOD;

	let buttonData = null;
	$: buttonData = tailscaleDisabled ? { buttonText: "Connect via Tailscale", buttonTooltip: switchTooltip }
		: updateButtonData($connectionState, connectTailscale);
</script>
<h1 class="text-lg font-bold">Networking</h1>
{#if $browserPodState === "CONNECTED"}
	<PanelButton buttonImage="assets/browserpod.svg" clickUrl={networkData.browserPodDashboardUrl} buttonText="Connected to BrowserPod">
		<i class="fas fa-circle fa-xs ml-auto text-green-500" title="Connected"></i>
	</PanelButton>
{:else}
	<BrowserPodButton/>
{/if}
<PanelButton buttonImage="assets/tailscale.svg" clickUrl={buttonData.clickUrl} clickHandler={buttonData.clickHandler} rightClickHandler={buttonData.rightClickHandler}
	buttonTooltip={buttonData.buttonTooltip} buttonText={buttonData.buttonText} bgColor={tailscaleDisabled ? disabledColor : enabledColor}>
	{#if $connectionState == "CONNECTED"}
		<i class='fas fa-circle fa-xs ml-auto {$exitNode ? 'text-green-500' : 'text-amber-500'}' title={$exitNode ? 'Ready' : 'No exit node'}></i>
	{/if}
</PanelButton>
<p>WebVM can connect to the Internet via BrowserPod or Tailscale</p>
<p>Using one of them is required since browsers do not support TCP/UDP sockets (yet!)</p>
