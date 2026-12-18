import { get, writable } from 'svelte/store';
import { baseName, parentDir, shellSafeName } from './paths.js';

export const EXPORT_DIR = '/workspace';

// Handles to the live VM and the two devices that JavaScript can talk to.
// CheerpX gives no JS access to the ext2 root, so imports go through the
// in-memory DataDevice (/data) and exports through the IDB export dir.
export const workspace = writable({
	ready: false,
	vm: null,
	dataDevice: null,
	exportDevice: null,
	diskImageType: null,
	uid: undefined,
	gid: undefined,
	homeDir: '/home/user',
});

export function attachWorkspace({ homeDir, ...devices }) {
	workspace.set({ ...devices, homeDir: homeDir || '/home/user', ready: true });
}

function requireReady() {
	const state = get(workspace);
	if (!state.ready) throw new Error('WebVM is not ready yet');
	return state;
}

function downloadBlob(blob, name) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyIntoHome(name) {
	const { vm, uid, gid, homeDir } = requireReady();
	const res = await vm.run('/bin/cp', [`/data/${name}`, `${homeDir}/${name}`], { uid, gid });
	if (res.status !== 0) throw new Error(`cp ${name} exited with ${res.status}`);
	const chmod = await vm.run('/bin/chmod', ['666', `${homeDir}/${name}`], { uid: 0, gid: 0 });
	if (chmod.status !== 0) throw new Error(`chmod ${name} exited with ${chmod.status}`);
	return name;
}

// Upload one File (binary-safe) and copy it from /data into the terminal's working directory.
export async function importFile(file) {
	const { dataDevice } = requireReady();
	const name = shellSafeName(file.name);
	await dataDevice.writeFile(`/${name}`, new Uint8Array(await file.arrayBuffer()));
	return await copyIntoHome(name);
}

export async function importFiles(files) {
	const imported = [];
	for (const file of files) imported.push(await importFile(file));
	return imported;
}

// Save a text snippet from the UI into the terminal's working directory, e.g. pasted code.
export async function saveSnippet(name, text) {
	const { dataDevice } = requireReady();
	const safe = shellSafeName(name);
	await dataDevice.writeFile(`/${safe}`, text);
	return await copyIntoHome(safe);
}

// Copy a VM path into the IDB export dir, then hand it to the browser.
// Folders are tarred because readFileAsBlob only reads single files.
export async function exportPath(vmPath, isDir = false) {
	const { vm, exportDevice } = requireReady();
	const path = String(vmPath || '').trim();
	if (!path.startsWith('/')) throw new Error('Use an absolute path, e.g. /home/user/notes.txt');

	const downloadName = isDir ? `${shellSafeName(path)}.tar` : shellSafeName(path);
	const staged = `${EXPORT_DIR}/${downloadName}`;
	const args = isDir
		? ['-cf', staged, '-C', parentDir(path), baseName(path)]
		: [path, staged];
	const res = await vm.run(isDir ? '/bin/tar' : '/bin/cp', args);
	if (res.status !== 0) throw new Error(`${isDir ? 'tar' : 'cp'} exited with ${res.status}`);

	const blob = await exportDevice.readFileAsBlob(`/${downloadName}`);
	if (!blob) throw new Error('File not found in the export directory');
	downloadBlob(blob, downloadName);
	// Keep the export dir empty; ignore failures, the download already happened.
	await vm.run('/bin/rm', ['-f', staged]).catch(() => {});
	return downloadName;
}

export async function copyText(text) {
	if (navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(text);
		return true;
	}
	throw new Error('Clipboard is not available (needs a secure context)');
}

export async function storageStatus() {
	const estimate = (await navigator.storage?.estimate?.()) || {};
	return { usage: estimate.usage ?? null, quota: estimate.quota ?? null };
}

export function formatBytes(n) {
	if (n === null || n === undefined) return 'unknown';
	const units = ['B', 'KB', 'MB', 'GB'];
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
