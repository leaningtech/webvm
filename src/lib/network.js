import { writable } from 'svelte/store';
import { browser } from '$app/environment'

let authKey = undefined;
let controlUrl = undefined;
if(browser)
{
	let params = new URLSearchParams("?"+window.location.hash.substr(1));
	authKey = params.get("authKey") || undefined;
	controlUrl = params.get("controlUrl") || undefined;
}
let dashboardUrl = controlUrl ? null : "https://login.tailscale.com/admin/machines";
let resolveLogin = null;
let rejectLogin = null;
let loginPromise = null;
// The state of the Tailscale connection
let connectionState = writable("DISCONNECTED");
let exitNode = writable(false);

// The CheerpX module
let CheerpX = null;
// The network the VM gets at boot: the loopback network for 127.0.0.0/8, and for everything else placeholderNetwork
// until the user connects a backend, and then the backend
let routingNetwork = null;
// The address a server binds to accept connections on every network
const ANY_ADDRESS = "0.0.0.0";
// The network the user connected
let backend = null;
// The Tailscale network, from when the user starts logging in
let tailscale = null;

function resetLoginPromise()
{
	loginPromise = new Promise((f,r) => {
		resolveLogin = f;
		rejectLogin = r;
	});
}

function validateLoginUrl(url)
{
	const parsedUrl = new URL(url);
	if(parsedUrl.protocol != "https:" && parsedUrl.protocol != "http:")
		throw new Error("Invalid Tailscale login URL scheme");
	return parsedUrl.href;
}

function loginUrlCb(url)
{
	try
	{
		url = validateLoginUrl(url);
	}
	catch(e)
	{
		connectionState.set("LOGINFAILED");
		rejectLogin(e);
		resetLoginPromise();
		return;
	}
	connectionState.set("LOGINREADY");
	resolveLogin(url);
}

function stateUpdateCb(state)
{
	switch(state)
	{
		case 6 /*Running*/:
		{
			useBackend(tailscale);
			connectionState.set("CONNECTED");
			break;
		}
	}
}

function netmapUpdateCb(map)
{
	networkData.currentIp = map.self.addresses[0];
	var exitNodeFound = false;
	for(var i=0; i < map.peers.length;i++)
	{
		if(map.peers[i].exitNode)
		{
			exitNodeFound = true;
			break;
		}
	}
	if(exitNodeFound)
	{
		exitNode.set(true);
	}
}

async function startLogin()
{
	connectionState.set("LOGINSTARTING");
	const url = await loginPromise;
	networkData.loginUrl = url;
	return url;
}

const tailscaleOptions = { authKey: authKey, controlUrl: controlUrl, loginUrlCb: loginUrlCb, stateUpdateCb: stateUpdateCb, netmapUpdateCb: netmapUpdateCb };

// Stands in for the backend until the user connects one, which the routing network then adds and routes to. The
// VM's sockets are refused meanwhile.
// NOTE: The routing network leaves a null out of a bind on 0.0.0.0, so this takes no sockets once a backend is
//       connected
const placeholderNetwork = {
	TCPSocket() { return null; },
	// NOTE: A server on 0.0.0.0 is left to the loopback network, and the routing network binds it on the backend once
	//       the user connected one
	TCPServerSocket() { return null; },
	// NOTE: Without a backend the socket is refused, so that a bind on 0.0.0.0 fails straight away. The routing network
	//       leaves a null out of the bind, and the datagrams the VM then sends to other addresses would go nowhere: a
	//       DNS lookup took about 10 seconds to fail that way.
	UDPSocket() { return backend ? null : refusedSocket(); },
	// NOTE: The backends are brought up by the code that connects them, before useBackend hands them any socket
	up() { return Promise.resolve(); }
};

// A socket that fails to open, which a bind treats as a refused address
function refusedSocket()
{
	const opened = Promise.reject(new Error("Socket refused"));
	// NOTE: Marks the rejection as handled, the routing network only waits for it after the other members of a bind
	opened.catch(() => {});
	return { opened: opened, closed: Promise.resolve(), close() { return Promise.resolve(); } };
}

// Hands the VM's sockets to net
function useBackend(net)
{
	if(backend !== null)
		return;
	backend = net;
	routingNetwork.addNetwork(net);
}

// Returns the networkInterface for Linux.create, with the CheerpX module that creates the backends. 127.0.0.0/8 goes to
// a loopback network in the browser, which needs no backend, and everything else to the backend once the user
// connected one.
export async function createNetworkInterface(cheerpX)
{
	CheerpX = cheerpX;
	const loopback = await cheerpX.StreamNetwork({});
	routingNetwork = await cheerpX.RoutingNetwork({
		networks: [loopback, placeholderNetwork],
		route: (protocol, address, port) => address.startsWith("127.") ? loopback : (backend ?? placeholderNetwork)
	});
	return routingNetwork;
}

export async function connectTailscale()
{
	if(CheerpX === null)
		return;
	// NOTE: Logging in with an auth key produces no login URL. The login window opens before any await, which popup
	//       blockers would refuse.
	const w = authKey ? null : window.open("login.html", "_blank");
	connectionState.set(authKey ? "LOGINSTARTING" : "DOWNLOADING");
	tailscale = await CheerpX.TailscaleNetwork(tailscaleOptions);
	tailscale.up();
	if(w === null)
		return;
	try
	{
		w.location.href = await startLogin();
	}
	catch(e)
	{
		w.close();
		console.warn(e);
	}
}

async function handleCopyIP(event)
{
	// To prevent the default contexmenu from showing up when right-clicking..
	event.preventDefault();
	// Copy the IP to the clipboard.
	try
	{
		await window.navigator.clipboard.writeText(networkData.currentIp)
		connectionState.set("IPCOPIED");
		setTimeout(() => {
			connectionState.set("CONNECTED");
		}, 2000);
	}
	catch(msg)
	{
		console.log("Copy ip to clipboard: Error: " + msg);
	}
}


export function updateButtonData(state, handleConnect) {
	switch(state) {
		case "DISCONNECTED":
			return {
				buttonText: "Connect via Tailscale",
				isClickable: true,
				clickHandler: handleConnect,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
		case "DOWNLOADING":
			return {
				buttonText: "Loading IP stack...",
				isClickable: false,
				clickHandler: null,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
		case "LOGINSTARTING":
			return {
				buttonText: "Starting Login...",
				isClickable: false,
				clickHandler: null,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
		case "LOGINREADY":
			return {
				buttonText: "Login to Tailscale",
				isClickable: true,
				clickHandler: null,
				clickUrl: networkData.loginUrl,
				buttonTooltip: null,
				rightClickHandler: null
			};
		case "LOGINFAILED":
			return {
				buttonText: "Invalid login URL",
				isClickable: false,
				clickHandler: null,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
		case "CONNECTED":
			return {
				buttonText: `IP: ${networkData.currentIp}`,
				isClickable: true,
				clickHandler: null,
				clickUrl: networkData.dashboardUrl,
				buttonTooltip: "Right-click to copy",
				rightClickHandler: handleCopyIP
			};
		case "IPCOPIED":
			return {
				buttonText: "Copied!",
				isClickable: false,
				clickHandler: null,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
		default:
			return {
				buttonText: `Text for state: ${state}`,
				isClickable: false,
				clickHandler: null,
				clickUrl: null,
				buttonTooltip: null,
				rightClickHandler: null
			};
	}
}

export const networkData = { currentIp: null, connectionState: connectionState, exitNode: exitNode, loginUrl: null, dashboardUrl: dashboardUrl };

resetLoginPromise();
