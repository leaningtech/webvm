// Path helpers shared by the workspace UI. Kept free of Svelte imports so they are testable in Node.

export function baseName(p) {
	return String(p || '').split(/[\\/]/).pop();
}

// File names are used both as a VM path segment and a browser download name.
// Keep them to a safe charset and never let "." or ".." through.
export function shellSafeName(p) {
	const name = baseName(p).replace(/[^\w.\-+]/g, '_');
	if (name === '' || /^\.+$/.test(name)) return 'file';
	return name;
}

export function parentDir(p) {
	const parts = String(p || '').split('/');
	parts.pop();
	return parts.join('/') || '/';
}
