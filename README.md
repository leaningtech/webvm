# WebVM

[![Discord server](https://img.shields.io/discord/988743885121548329?color=%235865F2&logo=discord&logoColor=%23fff)](https://discord.gg/yWRr2YnD9c)
[![Issues](https://img.shields.io/github/issues/leaningtech/webvm)](https://github.com/leaningtech/webvm/issues)

This repository hosts the source code for [https://webvm.io](https://webvm.io), a Linux virtual machine that runs in your browser.

Try out the new Alpine / Xorg / i3 graphical environment: [https://webvm.io/alpine.html](https://webvm.io/alpine.html)

<img src="/assets/welcome_to_WebVM_alpine_2024.png" width="90%">

## What is WebVM?

WebVM is a server-less virtual environment running fully client-side in HTML5/WebAssembly. It's designed to be Linux ABI-compatible and runs an unmodified Debian distribution including many native development toolchains.

WebVM is powered by the **CheerpX** virtualization engine, which provides:

- x86-to-WebAssembly JIT compiler
- Virtual block-based file system
- Linux syscall emulator
- Safe, sandboxed client-side execution

## Add a Linux-like environment to your app: BrowserPod

WebVM is a complete Linux machine you open in a browser tab. To put a Linux-like environment inside your own web app, playground or AI agent, with near-instant starts and Node.js, npm, git and bash ready to use, try [BrowserPod](https://browserpod.io), our microVM for the browser (`npm install @leaningtech/browserpod`).

Both run on the user's device, so they complement cloud sandboxes rather than replace them.

## Table of Contents

- [Add a Linux-like environment to your app: BrowserPod](#add-a-linux-like-environment-to-your-app-browserpod)
- [Networking](#networking)
  - [BrowserPod](#browserpod)
  - [Tailscale](#tailscale)
- [Development & Customization](#development--customization)
  - [Deploy to GitHub Pages](#deploy-to-github-pages)
  - [Local Serving & Image Configuration](#local-serving--image-configuration)
- [Claude AI Integration](#claude-ai-integration)
- [Community & Support](#community--support)
- [Learn More](#learn-more)
- [How WebVM compares](#how-webvm-compares)
- [License](#license)

> [!NOTE]
> Visit [https://webvm.io](https://webvm.io) to get started immediately in your browser. No setup required.
>
> For local setup, custom image builds, and fork/deploy guidance, see [Development & Customization](#development--customization).

## Networking

Browsers do not support TCP/UDP sockets (yet!), so WebVM connects to the outside world through one of two backends:

- **BrowserPod**: sign in with GitHub and you are online. The quickest way to get going.
- **Tailscale**: reach your private network and, with an exit node, the public internet too.

Servers on `localhost` work without either of them, so you can start a web server in WebVM and talk to it from the same VM straight away.

> [!NOTE]
> Some low-level networking operations (especially ICMP used by `ping`) are not currently available in this environment. For connectivity checks, use `curl` or `wget`.

> [!NOTE]
> WebVM uses the first backend that connects. To switch to the other one, reload the page.

### BrowserPod

The first time a program tries to reach the Internet, for example `apt update` or `pip install`, WebVM offers to connect via BrowserPod. The program simply waits until you answer.

1.  Click "Connect via BrowserPod", either in the dialog or in the "Networking" panel from the sidebar
2.  Sign in with GitHub in the popup (allow popups for the site if your browser blocks it)
3.  That's it, the program carries on

A **Free** BrowserPod account gives you access to package managers and GitHub. Upgrade to a **Pro** account for full Internet access. Once connected, the button in the "Networking" panel takes you to your [BrowserPod dashboard](https://console.browserpod.io).

If you would rather stay offline, click "Not now" and the program gets a connection error instead. Tick "Don't show again" to stop WebVM from asking. You can still connect from the "Networking" panel at any time.

### Tailscale

#### Local network

1.  Open the "Networking" panel from the sidebar
2.  Click "Connect via Tailscale"
3.  Log in (create a free account at [tailscale.com](https://tailscale.com) if needed)
4.  Click "Connect" when prompted

WebVM now has access to all machines in your Tailscale network!

#### Internet Usage Tips

> [!TIP]
> On slower connections there may be a short delay before initialisation. Connection status is shown as a colored dot on the button: orange = local network, green = global/internet. The button text shows your Tailscale IP address once connected.

To access the public internet from WebVM, set up an **Exit Node** on another device in your Tailscale network:

1. Follow the [Tailscale Exit Node quickstart](https://tailscale.com/kb/1408/quick-guide-exit-nodes?tab=linux) (sections: "Advertise a device as an exit node")
2. WebVM automatically uses the exit node once advertised

#### Using an Auth Key

As an alternative to interactive login, add your Tailscale auth key to the URL fragment:

```
https://webvm.io/#authKey=<your-ephemeral-key>
```

This is equivalent to Tailscale's `--authkey` option.

> [!TIP]
> If you also need a custom control server, add `controlUrl` in the same URL fragment and separate values with `&`, for example: `#authKey=...&controlUrl=...`.

#### Self-Hosting Tailscale with Headscale

We also support [headscale](https://headscale.net/stable/), a selfhosted open source implementation of the Tailscale control server.
Because Headscale does not add CORS headers by default, you will need a proxy in front of it. See the [Headscale reverse proxy setup docs](https://headscale.net/stable/ref/integration/reverse-proxy/#nginx) for an example.

Once ready, add the following line to your `location /` block in your nginx config file.

```nginx
if ($http_origin = "https://yourdomain.com") {
    add_header 'Access-Control-Allow-Origin' "$http_origin";
    add_header 'Access-Control-Allow-Credentials' 'true' always;
}
```

Then access WebVM with:

```
https://yourdomain.com/#controlUrl=<your-headscale-url>
```

## Development & Customization

> [!NOTE]
> Users have root privileges by default. `sudo` is not installed though this can easily be added to the Dockerfile if needed.

### Deploy to GitHub Pages

This is a simple, beginner-friendly workflow. For local hosting and customization, see below [Local Serving & Image Configuration](#local-serving--image-configuration).

Fork the WebVM repository to deploy your own version to GitHub Pages:

<img src="/assets/fork_deploy_instructions.gif" alt="deploy_instructions_gif" width="90%">

1. **Fork the repository**
2. **Enable GitHub Pages** _via forked repository_ in Settings → Pages using "GitHub Actions" as source
3. **Run the `Deploy` workflow** from Actions
4. After completion, open the URL shown under the `deploy_to_github_pages` job

<img src="/assets/result.png" width="70%">

The same `Deploy` workflow also builds custom `.ext2` disk images from a Dockerfile. You can point it at `dockerfiles/debian_mini` or another Dockerfile, then either publish the result as a GitHub Release asset or deploy the Pages build from your fork.

> [!NOTE]
> `dockerfiles/debian_large` is too large of an image for GitHub pages.

### Local Serving & Image Configuration

#### 1. Clone the repository

```sh
git clone https://github.com/leaningtech/webvm.git
cd webvm
```

#### 2. Put your image in `custom-disk-images/`

This repository includes a persistent `custom-disk-images/` directory for local `.ext2` files.

To use the official Debian mini image, download it from Releases:

[debian_mini_20230519_5022088024.ext2](https://github.com/leaningtech/webvm/releases/download/ext2_image/debian_mini_20230519_5022088024.ext2)

You can also copy in an image you built yourself.

#### 3. Point WebVM to your local image

Edit `config_public_terminal.js`:

```js
export const diskImageUrl =
  "/custom-disk-images/debian_mini_20230519_5022088024.ext2";
export const diskImageType = "bytes";
```

#### 4. Install dependencies and build

```sh
npm install
npm run build
```

#### 5. Start Nginx and open WebVM

```sh
nginx -p . -c nginx.conf
```

Then open http://127.0.0.1:8081 and enjoy your local WebVM!

For the full Alpine desktop environment, see [leaningtech/alpine-image](https://github.com/leaningtech/alpine-image).

For more details, see [CheerpX Custom Images documentation](https://cheerpx.io/docs/guides/custom-images).

> [!TIP]
> For Python3 REPL, the `Deploy` workflow takes into account the `CMD` specified in the Dockerfile.
>
> To build a REPL you can simply change `CMD [ "/bin/bash" ]` to `CMD [ "/usr/bin/python3" ]` and deploy.

## Claude AI Integration

To access Claude AI, you need an API key. Follow these steps to get started:

#### 1. Create an account

- Visit [Anthropic Console](https://console.anthropic.com/login) and sign up with your e-mail. You'll receive a sign in link to the Anthropic Console.

#### 2. Get your API key

- Once logged in, navigate to **Get API keys**.
- Purchase the amount of credits you need. After completing the purchase, you'll be able to generate the key through the API console.

#### 3. Log in with your API key

- Navigate to your WebVM and hover over the robot icon. This will show the Claude AI Integration tab. For added convenience, you can click the pin button in the top right corner to keep the tab in place.
- You'll see a prompt where you can insert your Claude API key.

#### 4. Start using Claude AI

- Once your API key is entered, you can begin interacting with Claude AI by asking questions such as:

**"Solve the CTF challenge at `/home/user/chall1.bin.` Note that the binary reads from stdin."**

<img src="/assets/webvm_claude_ctf.gif" alt="deploy_instructions_gif" width="90%">

**Important:** Your API key is private and should never be shared. We do not have access to your key, it is only stored locally in your browser.

## Community & Support

**Report issues:** Use [GitHub Issues](https://github.com/leaningtech/webvm/issues) to report bugs or request features.

**Chat with us:** Join our [Discord community](https://discord.gg/yTNZgySKGa) to discuss WebVM, share ideas, and get help.

## Learn More

**Articles & Resources:**

- [WebVM: Server-less x86 virtual machines in the browser](https://leaningtech.com/webvm-server-less-x86-virtual-machines-in-the-browser/)
- [WebVM: Linux Virtualization in WebAssembly with Full Networking via Tailscale](https://leaningtech.com/webvm-virtual-machine-with-networking-via-tailscale/)
- [Mini.WebVM: Your own Linux box from Dockerfile, virtualized in the browser via WebAssembly](https://leaningtech.com/mini-webvm-your-linux-box-from-dockerfile-via-wasm/)
- [Crafting the Impossible: X86 Virtualization in the Browser with WebAssembly](https://www.youtube.com/watch?v=VqrbVycTXmw) — Talk at JsNation 2022

**Example Deployment:**

- [Mini.WebVM Reference](https://mini.webvm.io) — A running example deployed to GitHub Pages

**Technology Behind WebVM:**

This project is powered by:

- **[CheerpX](https://cheerpx.io/)** — x86-to-WebAssembly JIT compiler | by [Leaning Technologies](https://leaningtech.com/)
- **[xterm.js](https://xtermjs.org/)** — Web-based terminal emulator
- **[BrowserPod](https://browserpod.io/)** — Internet access with a GitHub login
- **[Tailscale](https://tailscale.com/)** — VPN networking layer
- **[lwIP](https://savannah.nongnu.org/projects/lwip/)** — TCP/IP stack, compiled for the Web via [Cheerp](https://github.com/leaningtech/cheerp-meta/)

**Versioning:**

WebVM uses the [CheerpX](https://www.npmjs.com/package/@leaningtech/cheerpx) NPM package, which is updated on every release.

Every build is immutable. If a specific version works well for you today, it will keep working forever.

## How WebVM compares

| | How programs run | What runs | Networking | Embeddable library | Licence | Where it wins |
|---|---|---|---|---|---|---|
| **WebVM / CheerpX** | x86 binaries JIT-compiled to WebAssembly by CheerpX, with a Linux syscall emulator | Unmodified x86 Debian, including native toolchains such as gcc and Python | • BrowserPod, with a GitHub sign-in: package managers and GitHub for free, the full internet with Pro<br>• Tailscale: your private network, and the internet through an exit node | [`@leaningtech/cheerpx`](https://www.npmjs.com/package/@leaningtech/cheerpx) | CheerpX Community License: free for individuals, open-source projects and technical evaluations; other business use needs a commercial licence | Full unmodified x86 Linux in a tab, with a ready-made page you can fork and deploy |
| **[BrowserPod](https://browserpod.io)** | A Linux-like kernel in WebAssembly | Node.js, Rust, Python (preview), npm, git, bash | Page `fetch()` to CORS-enabled origins; BrowserPod Edge adds TCP and public URLs for servers in the pod | [`@leaningtech/browserpod`](https://www.npmjs.com/package/@leaningtech/browserpod) | BrowserPod Community Licence: free for any use, with attribution | Embedding a dev environment for Node.js, git and AI coding CLIs in your own product |
| **[unkernel](https://github.com/pithings/unkernel)** | The Linux kernel compiled to WebAssembly; arm64 user programs emulated | Unmodified arm64 Alpine and Debian packages | Linux's own TCP/IP stack, through host sockets, a Wisp proxy or Tailscale | `unkernel` | SDK MIT, kernel GPL-2.0 | Real Linux kernel behaviour (`fork`, `/proc`, cgroups) and fully open-source code |
| **[WebContainers](https://webcontainers.io)** | A Node.js-compatible runtime on the browser's JavaScript engine | Node.js toolchains; only JavaScript and WebAssembly, no native addons | Dev servers open in the page as preview URLs | `@webcontainer/api` | Free for open source and prototypes; commercial production use needs a licence | Node.js web frameworks and dev servers such as Vite and Next.js |
| **[v86](https://github.com/copy/v86)** | A whole x86 PC emulated, with machine code JIT-compiled to WebAssembly | 32-bit x86 operating systems: Linux, BSD, DOS, older Windows | Emulated network card, through an in-browser, WebSocket, Wisp or `fetch` backend | `v86` | BSD-2-Clause | Running whole, unmodified operating systems, including non-Linux ones |

## License

WebVM is released under the Apache License, Version 2.0.

You are welcome to use, modify, and redistribute the contents of this repository.

The public CheerpX deployment is provided **as-is** and is **free to use** for technological exploration, testing and use by individuals. Any other use by organizations, including non-profit, academia and the public sector, requires a license. Downloading a CheerpX build for the purpose of hosting it elsewhere is not permitted without a commercial license.

Read more [here](https://cheerpx.io/docs/licensing) about our licensing practices.

If you want to build a product on top of CheerpX/WebVM, please see our other licensing options: [CheerpX licensing](https://cheerpx.io/licensing) or get in touch: sales@leaningtech.com
