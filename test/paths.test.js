import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseName, parentDir, shellSafeName } from '../src/lib/paths.js';

test('baseName keeps the last segment', () => {
	assert.equal(baseName('/home/user/notes.txt'), 'notes.txt');
	assert.equal(baseName('C:\\Users\\tabre\\a.sh'), 'a.sh');
	assert.equal(baseName(''), '');
});

test('shellSafeName strips separators and dot segments', () => {
	assert.equal(shellSafeName('/home/user/notes.txt'), 'notes.txt');
	assert.equal(shellSafeName('..'), 'file');
	assert.equal(shellSafeName('.'), 'file');
	assert.equal(shellSafeName('.bashrc'), '.bashrc');
	assert.equal(shellSafeName('a b;rm -rf x.sh'), 'a_b_rm_-rf_x.sh');
	assert.equal(shellSafeName('/'), 'file');
});

test('parentDir walks up one level', () => {
	assert.equal(parentDir('/home/user/project'), '/home/user');
	assert.equal(parentDir('/home/user/'), '/home/user');
	assert.equal(parentDir('proj'), '/');
});
