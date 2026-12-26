/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * End-to-end test of the shared-process bridge against the bundled smartd
 * (resources/smartd, built by scripts/smart/bundle-smartd.sh). A stand-in CLI
 * replaces Claude Code so the test needs no account.
 */

import assert from 'assert';
import * as cp from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { Event } from '../../../../base/common/event.js';
import { FileAccess } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { NullLogService } from '../../../log/common/log.js';
import { ISmartSession } from '../../common/smart.js';
import { SmartService } from '../../node/smartService.js';

const FAKE_CLI = `#!/usr/bin/env node
const argv = process.argv.slice(2);
process.stdout.write('FAKE READY ' + (argv[0] || '') + '\\r\\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => process.stdout.write('got:' + JSON.stringify(d) + '\\r\\n'));
`;


suite('SmartService (smartd bridge)', function () {
	this.timeout(60_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	const appRoot = FileAccess.asFileUri('').fsPath.replace(/[\\/]out[\\/]?$/, '');
	const git = (cwd: string, ...args: string[]) => cp.execFileSync('git', args, { cwd, encoding: 'utf8' });

	test('runs the smart CLI, watches sessions, attaches to a session PTY, reads base files', async function () {
		try {
			await fs.access(join(appRoot, 'resources', 'smartd', 'server', 'dist', 'bin.js'));
		} catch {
			this.skip(); // run scripts/smart/bundle-smartd.sh first
		}
		const tmp = await fs.mkdtemp(join(tmpdir(), 'smart-svc-'));
		const root = join(tmp, 'repo');
		const home = join(tmp, 'h');
		await fs.mkdir(join(root, '.smart', 'agents'), { recursive: true });
		await fs.writeFile(join(root, '.smart', 'agents', 'coder.md'), '---\nid: coder\ndescription: c\n---\nCoder.\n');
		await fs.writeFile(join(root, '.gitignore'), '.smart/.runs/\n.smart/.index/\n');
		await fs.writeFile(join(root, 'a.txt'), 'base\n');
		const fake = join(tmp, 'fake-cli.js');
		await fs.writeFile(fake, FAKE_CLI, { mode: 0o755 });
		git(root, 'init', '-q', '-b', 'main');
		git(root, 'add', '-A');
		git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
		const head = git(root, 'rev-parse', 'HEAD').trim();

		const service = new SmartService({ appRoot } as INativeEnvironmentService, new NullLogService());
		const env = { SMART_HOME: home, SMART_CLI_CLAUDE_CODE: fake, PATH: process.env.PATH ?? '' };
		try {
			const status = await service.configure({ env });
			assert.ok(status.ok, status.error);
			assert.ok(status.node.endsWith(join('resources', 'smartd', 'node')));

			await service.watch(root);
			const sessionsChanged = Event.toPromise(Event.filter(service.onDidChangeSessions, r => r === root));
			const s = JSON.parse(await service.run(root, ['new', '--agent', 'coder', '--no-attach', '--json', 'xin chào'])) as ISmartSession;
			assert.strictEqual(s.state, 'running');
			await sessionsChanged;

			let screen = '';
			const screenShows = (text: string) => new Promise<void>(resolve => {
				const l = service.onTerminalData(e => {
					if (e.id === s.id) {
						screen += e.data;
						if (screen.includes(text)) {
							l.dispose();
							resolve();
						}
					}
				});
			});
			const ready = screenShows('FAKE READY xin chào');
			await service.attach(s.id, 100, 30);
			await ready;
			const echoed = screenShows('got:');
			await service.input(s.id, 'hello\r');
			await echoed;
			await service.detach(s.id);

			assert.strictEqual(await service.readBase(root, head, 'a.txt'), 'base\n');
			assert.strictEqual(await service.readBase(root, head, 'missing.txt'), '');
			await assert.rejects(service.run(root, ['done', 'no-such-session']), /Không có session/);
			assert.match(await service.run(root, ['done', s.id, '--discard']), /đã bỏ/);
		} finally {
			await service.run('', ['daemon', 'stop']).catch(() => { });
			service.dispose();
			await fs.rm(tmp, { recursive: true, force: true });
		}
	});
});
