<script>
	import { networkData, connectBrowserPod, TAILSCALE } from '$lib/network.js'
	import PanelButton from './PanelButton.svelte';
	var browserPodState = networkData.browserPodState;
	var activeBackend = networkData.activeBackend;

	// The VM keeps the sockets it opened on a backend, so switching to the other one needs a reload
	const switchTooltip = "Reload the page to switch";
	$: disabled = $activeBackend === TAILSCALE;
	$: busy = $browserPodState === "CONNECTING";
	// Once Tailscale connected, an attempt that is still running or failed no longer matters
	$: text = disabled ? "Connect via BrowserPod"
		: $browserPodState === "CONNECTING" ? "Connecting..."
		: $browserPodState === "CONNECTFAILED" ? "Try again"
		: "Connect via BrowserPod";
	$: tooltip = disabled ? switchTooltip : "Sign in to BrowserPod with GitHub";
</script>
<PanelButton buttonImage="assets/browserpod.svg" clickHandler={busy || disabled ? null : connectBrowserPod}
	buttonTooltip={tooltip} buttonText={text} bgColor={disabled ? "bg-neutral-700 opacity-50 cursor-not-allowed" : "bg-neutral-700"}/>
{#if !disabled && $browserPodState === "CONNECTFAILED"}
	<p class="text-sm text-red-400">{networkData.errorMessage}</p>
{/if}
