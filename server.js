// Minimal static server for the WebVM build. CheerpX needs cross-origin isolation.
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

const PORT = 8081;
const build = path.resolve('build');
const types = {
	'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
	'.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon',
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
	'.ext2': 'application/octet-stream', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain'
};

function resolveFile(pathname) {
	// custom-disk-images is served from the repo root, everything else from build/
	const base = pathname.startsWith('/custom-disk-images/') ? path.resolve('.') : build;
	let file = path.join(base, pathname);
	if (!file.startsWith(base)) return null; // no path traversal
	try {
		if (statSync(file).isDirectory()) file = path.join(file, 'index.html');
		if (statSync(file).isFile()) return file;
	} catch {
		if (!path.extname(file)) {
			try {
				if (statSync(path.join(build, 'index.html')).isFile()) return path.join(build, 'index.html');
			} catch {}
		}
	}
	return null;
}

const server = http.createServer((req, res) => {
	const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
	const file = resolveFile(pathname);
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
	res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
	if (!file) {
		res.writeHead(404, { 'Content-Type': 'text/plain' });
		return res.end('Not found');
	}
	res.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream' });
	createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
	console.log(`WebVM running at http://127.0.0.1:${PORT}`);
	exec(`start "" http://127.0.0.1:${PORT}`);
});

server.on('error', (err) => {
	if (err.code !== 'EADDRINUSE') throw err;
	console.log('WebVM is already running, opening it.');
	exec(`start "" http://127.0.0.1:${PORT}`);
});
