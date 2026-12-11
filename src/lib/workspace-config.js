import { baseName, parentDir, shellSafeName } from './paths.js';

// The VM writes every export here; it is an IDBDevice mount, the only place
// JavaScript is allowed to read files back out of CheerpX.
export const EXPORT_DIR = '/home/user/workspace';

export const workspace = {
	root: '/home/user',
	uploadedDir: '/data',
	exportDir: EXPORT_DIR,
	baseName,
	parentDir,
	shellSafeName,
};
