import { writable, get } from 'svelte/store';
import { browser } from '$app/environment'
import { tryPlausible } from '$lib/plausible.js'

// The backends WebVM can connect the VM to
export const TAILSCALE = "tailscale";
export const BROWSERPOD = "browserpod";

// The VM's address on the BrowserPod portal, the same one BrowserPod itself uses
const BROWSERPOD_LOCAL_IP = "192.168.1.100";
// The portal that accepts the session keys the console below hands out, the default of BrowserPod itself
const BROWSERPOD_ORIGIN = "https://main.browserportal.io";
// The console that hands out session keys
const CONSOLE_ORIGIN = "https://api.browserpod.io";
const BROWSERPOD_DASHBOARD_URL = "https://console.browserpod.io";
// The channel bpauth.html relays the session key over, see requestSessionKey
const LOGIN_CHANNEL = "browserpod-login";
// Marks our CA in the VM's bundle, so that installCaCertificate can replace the one of a previous connection
const CA_CERTIFICATE_MARKER = "# WebVM BrowserPod CA";
// Adds the CA certificate in $1, PEM, to the VM's trusted CAs, see installCaCertificate. Debian keeps them twice:
// in a bundle, and in a directory where OpenSSL finds a CA through a link named after the hash of its subject. The
// VM's curl and Python look in the directory, not in the bundle.
// NOTE: The VM's disk keeps its changes across reloads and every connection makes a new CA, so the previous one is
//       taken out of the bundle first, and the link is reused: the subject, so the hash, is always the same. OpenSSL
//       and GnuTLS skip what is not in a PEM block, our marker line included. A link with the same hash that is not
//       ours belongs to another CA, so ours takes the next free suffix.
const INSTALL_CA_SCRIPT = `certs=/etc/ssl/certs
[ -f "$certs/ca-certificates.crt" ] || exit 0
sed -i '/^${CA_CERTIFICATE_MARKER}$/,/^-----END CERTIFICATE-----$/d' "$certs/ca-certificates.crt" &&
printf '%s\\n%s\\n' '${CA_CERTIFICATE_MARKER}' "$1" >> "$certs/ca-certificates.crt" &&
printf '%s\\n' "$1" > "$certs/webvm-browserpod-ca.pem" || exit 1
command -v openssl > /dev/null || exit 0
hash=$(openssl x509 -hash -noout -in "$certs/webvm-browserpod-ca.pem") || exit 1
i=0
while [ -e "$certs/$hash.$i" ] && [ "$(readlink "$certs/$hash.$i")" != webvm-browserpod-ca.pem ]; do i=$((i + 1)); done
ln -sf webvm-browserpod-ca.pem "$certs/$hash.$i"`;

let authKey = undefined;
let controlUrl = undefined;
if(browser)
{
	let params = new URLSearchParams("?"+window.location.hash.substr(1));
	authKey = params.get("authKey") || undefined;
	controlUrl = params.get("controlUrl") || undefined;
}
// The BrowserPod session key, once the user signed in
let sessionKey = null;
// Drops the sign in that requestSessionKey is waiting for, if any
let cancelSignIn = null;
let dashboardUrl = controlUrl ? null : "https://login.tailscale.com/admin/machines";
let resolveLogin = null;
let rejectLogin = null;
let loginPromise = null;
// The state of the Tailscale connection
let connectionState = writable("DISCONNECTED");
let exitNode = writable(false);
// The state of the BrowserPod connection
let browserPodState = writable("DISCONNECTED");
// The backend the VM is connected to: null until one of them connects. The first one to connect wins, since the
// VM keeps the sockets it opened on it.
let activeBackend = writable(null);
// Set the first time the VM opens a socket while no backend is connected, so that the UI can tell the user that
// they need one
let networkNeeded = writable(false);

// The CheerpX module
let CheerpX = null;
// The network the VM gets at boot: the loopback network for 127.0.0.0/8, and for everything else placeholderNetwork
// until the user connects a backend, and then the backend
let routingNetwork = null;
// The address a server binds to accept connections on every network
const ANY_ADDRESS = "0.0.0.0";
// Picks the network of the backend the user connected for a socket, see useBackend: null until they connect one
let backendRoute = null;
// Settles the sockets that wait for a backend, see deferSocket: with the backend's route once the user connected one,
// or with null once they declined to
let settleWaitingSockets = null;
const backendReady = new Promise((resolve) => { settleWaitingSockets = resolve; });
// Set once the user declined to connect a backend. The VM's sockets are then refused until they connect one.
let networkDeclined = false;
// The Tailscale network, from when the user starts logging in
let tailscale = null;
// Resolves with the running VM's CheerpX.Linux, see setVM
let resolveVM = null;
const vmReady = new Promise((resolve) => { resolveVM = resolve; });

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
			// NOTE: If BrowserPod connected first, Tailscale keeps running but the VM does not use it
			if(useBackend(TAILSCALE, [tailscale], () => tailscale))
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

// Stands in for the backend until the user connects one, which the routing network then adds and routes to. A socket
// the VM opens meanwhile waits for it, see deferSocket.
// NOTE: Once a backend is connected this takes no more sockets: the routing network leaves a null out of a bind on
//       0.0.0.0, and routes everything else to the backend
const placeholderNetwork = {
	TCPSocket(remoteAddress, remotePort)
	{
		if(backendRoute)
			return null;
		return deferSocket((route) => route("tcp", remoteAddress, remotePort).TCPSocket(remoteAddress, remotePort));
	},
	// NOTE: A server on 0.0.0.0 is left to the loopback network, and the routing network binds it on the backend once
	//       the user connected one, so that starting one does not ask the user for a network
	TCPServerSocket(localAddress, options)
	{
		if(backendRoute || String(localAddress) === ANY_ADDRESS)
			return null;
		return deferSocket((route) => route("tcp", localAddress, options.localPort).TCPServerSocket(localAddress, options));
	},
	// NOTE: The routing network sends each datagram through the socket's member on the network route picks for it, the
	//       backend once the user connected one. So a socket that waited opens with nothing behind it, and the routing
	//       network binds it on the backend, as it does with every socket on 0.0.0.0 when a network is added. One bound
	//       on another address is not, and what it sends is lost.
	// NOTE: Once the user declined, the socket is refused, so that a bind on 0.0.0.0 fails straight away. The routing
	//       network leaves a null out of the bind, and the datagrams the VM then sends to other addresses would go
	//       nowhere: a DNS lookup took about 10 seconds to fail that way.
	UDPSocket(options)
	{
		if(backendRoute)
			return null;
		return deferSocket(() => detachedSocket(options)) ?? refusedSocket();
	},
	// NOTE: The backends are brought up by the code that connects them, before useBackend hands them any socket
	up() { return Promise.resolve(); }
};

// Returns a stand-in for the socket that create opens, with the backend's route, once the user connected a backend. It
// has the same opened, closed and close(). The socket is refused if the user declined to connect one.
// NOTE: The VM waits meanwhile, and signals do not interrupt the wait for a bind, nor for a connection that the VM
//       closed while it was opening: the kernel waits for those with signals blocked. Declining is how the user
//       gets the VM going again.
function deferSocket(create)
{
	networkNeeded.set(true);
	if(networkDeclined)
		return null;
	const socket = backendReady.then((route) => route ? create(route) : null);
	return {
		opened: socket.then((s) => s ? s.opened : Promise.reject(new Error("Socket refused"))),
		closed: socket.then((s) => s ? s.closed : undefined),
		close()
		{
			return socket.then((s) => s ? s.close() : undefined);
		}
	};
}

// A UDP socket with nothing behind it: it receives nothing, and what it sends is dropped
function detachedSocket(options)
{
	let resolveClosed = null;
	const closed = new Promise((resolve) => { resolveClosed = resolve; });
	const opened = Promise.resolve({ readable: new ReadableStream(), writable: new WritableStream(),
		localAddress: options.localAddress, localPort: options.localPort });
	return { opened: opened, closed: closed, close() { resolveClosed(); return Promise.resolve(); } };
}

// A socket that fails to open, which a bind treats as a refused address
function refusedSocket()
{
	const opened = Promise.reject(new Error("Socket refused"));
	// NOTE: Marks the rejection as handled, the routing network only waits for it after the other members of a bind
	opened.catch(() => {});
	return { opened: opened, closed: Promise.resolve(), close() { return Promise.resolve(); } };
}

// The user declined to connect a backend: the sockets that wait for one are refused, and so are new ones until the
// user connects a backend
export function declineNetwork()
{
	networkDeclined = true;
	settleWaitingSockets(null);
}

// Hands the VM's sockets to the networks of a backend, as route picks them, unless the other backend connected first:
// the networks are then left unused
function useBackend(kind, networks, route)
{
	if(get(activeBackend) !== null)
		return get(activeBackend) === kind;
	backendRoute = route;
	for(const net of networks)
		routingNetwork.addNetwork(net);
	activeBackend.set(kind);
	tryPlausible(kind === TAILSCALE ? "Tailscale connected" : "BrowserPod connected");
	settleWaitingSockets(route);
	return true;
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
		route: (protocol, address, port) => address.startsWith("127.") ? loopback
			: backendRoute ? backendRoute(protocol, address, port) : placeholderNetwork
	});
	return routingNetwork;
}

// Gives the running VM's CheerpX.Linux, which installCaCertificate runs the installer on
export function setVM(linux)
{
	resolveVM(linux);
}

// Adds the CA certificate, PEM, to the VM's bundle of trusted CAs, replacing the one of a previous connection.
// Runs as root alongside the user's programs.
async function installCaCertificate(pem)
{
	const linux = await vmReady;
	const result = await linux.run("/bin/sh", ["-c", INSTALL_CA_SCRIPT, "sh", pem.trimEnd()],
		{env: ["PATH=/usr/sbin:/usr/bin:/sbin:/bin"], cwd: "/", uid: 0, gid: 0});
	if(result.status !== 0)
		throw new Error(`Installing the CA certificate failed with status ${result.status}`);
}

// Returns an IPv4 address in dotted notation as a number, or null for an IPv6 one
function parseIpv4(address)
{
	const parts = address.split(".");
	if(parts.length != 4)
		return null;
	return Number(parts[0]) * 16777216 + Number(parts[1]) * 65536 + Number(parts[2]) * 256 + Number(parts[3]);
}

// Returns the route of the BrowserPod backend. The portal worker runs on Cloudflare, which does not let it connect to
// Cloudflare's own addresses, cloudflareRanges. HTTP and HTTPS to those go to fetchNetwork instead, which ends the
// VM's TLS in the page and hands the requests to the worker's fetch(). The rest goes to the portal, which refuses the
// other ports of Cloudflare's addresses.
function browserPodRoute(portal, fetchNetwork, cloudflareRanges)
{
	const ranges = cloudflareRanges.map((range) => {
		const [address, bits] = range.split("/");
		return { start: parseIpv4(address), size: 2 ** (32 - Number(bits)) };
	});
	const isCloudflareAddress = (address) => {
		const value = parseIpv4(String(address));
		return value !== null && ranges.some((range) => value >= range.start && value < range.start + range.size);
	};
	return (protocol, address, port) => {
		const fetched = protocol === "tcp" && (port === 80 || port === 443) && isCloudflareAddress(address);
		return fetched ? fetchNetwork : portal;
	};
}

export async function connectTailscale()
{
	if(CheerpX === null)
		return;
	// NOTE: Logging in with an auth key produces no login URL. The login window opens before any await, which popup
	//       blockers would refuse.
	const w = authKey ? null : window.open("login.html", "_blank");
	tryPlausible("Tailscale sign in");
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

// Asks the console for a session key, through the popup flow it offers to the origins on its CORS whitelist.
//
// WebVM sets COOP: same-origin to stay cross-origin isolated, so the console's popup is in a browsing context group
// of its own, where window.opener is null and the console cannot post the key back. With delivery=redirect the
// console sends the popup to bpauth.html on this origin instead, which relays the key over a BroadcastChannel: those
// are scoped to the origin, not to the browsing context group.
//
// Any page of this origin can post on the channel, and anyone can start a sign in that ends at bpauth.html, so the
// key is only taken with the nonce of this request, which the console hands back with it.
//
// We cannot tell that the user closed the popup, see below, so a new request drops the one still waiting, which then
// never settles: that is how the user starts over.
function requestSessionKey()
{
	if(cancelSignIn)
		cancelSignIn();
	return new Promise((resolve, reject) => {
		const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
		const loginUrl = `${CONSOLE_ORIGIN}/auth/github/login?mode=popup&delivery=redirect`
			+ `&origin=${encodeURIComponent(window.location.origin)}`
			+ `&nonce=${nonce}`;
		const popup = window.open(loginUrl, "browserpod-login", "width=600,height=700");
		if(!popup)
		{
			tryPlausible("BrowserPod popup blocked");
			reject(new Error("Popup blocked, allow popups for this site to sign in"));
			return;
		}
		// NOTE: The window of a popup in another browsing context group reports closed straight away, so watching it
		//       would cancel every sign in. A timeout gives up instead.
		const channel = new BroadcastChannel(LOGIN_CHANNEL);
		let timeout = 0;
		function cleanup()
		{
			channel.close();
			clearTimeout(timeout);
			cancelSignIn = null;
		}
		cancelSignIn = cleanup;
		channel.onmessage = (event) => {
			if(!event.data || event.data.type !== "AUTH_SUCCESS" || !event.data.sessionToken)
				return;
			if(event.data.nonce !== nonce)
				return;
			cleanup();
			resolve(event.data.sessionToken);
		};
		timeout = setTimeout(() => {
			cleanup();
			reject(new Error("Sign in timed out"));
		}, 120000);
	});
}

function browserPodFailed(e)
{
	networkData.errorMessage = e.message;
	browserPodState.set("CONNECTFAILED");
}

export async function connectBrowserPod()
{
	if(CheerpX === null)
		return;
	networkData.errorMessage = null;
	tryPlausible("BrowserPod sign in");
	if(sessionKey === null)
	{
		// We only learn when a sign in succeeds, so while the popup is open the button keeps offering to connect.
		// This also clears a previous failure. Clicking again starts over.
		browserPodState.set("DISCONNECTED");
		try
		{
			sessionKey = await requestSessionKey();
		}
		catch(e)
		{
			browserPodFailed(e);
			return;
		}
	}
	browserPodState.set("CONNECTING");
	let portal = null;
	let cloudflareRanges = null;
	try
	{
		// NOTE: PortalNetwork requires onListen, which it calls with the public URL of each port the VM listens on
		portal = await CheerpX.PortalNetwork({apiKey: sessionKey, apiOrigin: BROWSERPOD_ORIGIN,
			localIp: BROWSERPOD_LOCAL_IP, onListen: () => {}});
		({cloudflareRanges} = await portal.up());
	}
	catch(e)
	{
		// The portal refused the key, the next attempt signs in again
		sessionKey = null;
		browserPodFailed(e);
		return;
	}
	let fetchNetwork = null;
	try
	{
		const caCertificate = Promise.withResolvers();
		fetchNetwork = await CheerpX.FetchNetwork({localIp: BROWSERPOD_LOCAL_IP,
			onCaCertificate: (pem) => caCertificate.resolve(new TextDecoder().decode(pem)),
			fetch: (url, init) => portal.fetch(url, init)});
		// NOTE: The VM's sockets wait for useBackend, so none reaches fetchNetwork before the VM trusts its CA
		if(get(activeBackend) === null)
			await installCaCertificate(await caCertificate.promise);
	}
	catch(e)
	{
		browserPodFailed(e);
		return;
	}
	// NOTE: If Tailscale connected first, the portal stays up but the VM does not use it
	if(useBackend(BROWSERPOD, [fetchNetwork, portal], browserPodRoute(portal, fetchNetwork, cloudflareRanges)))
		browserPodState.set("CONNECTED");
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

export const networkData = { currentIp: null, connectionState: connectionState, exitNode: exitNode, loginUrl: null, dashboardUrl: dashboardUrl,
	browserPodState: browserPodState, activeBackend: activeBackend,
	networkNeeded: networkNeeded, errorMessage: null, browserPodDashboardUrl: BROWSERPOD_DASHBOARD_URL };

resetLoginPromise();
