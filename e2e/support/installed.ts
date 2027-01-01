import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The `notamify-mcp` command, installed from this checkout in its own environment. */
export const command = join(import.meta.dirname, '../.venv/bin/notamify-mcp');
if (!existsSync(command)) throw new Error('the server is not installed. Run e2e/install.sh');

/** The version in pyproject.toml, which the server must report. */
export const releaseVersion = /^version = "([^"]+)"$/m.exec(readFileSync(join(import.meta.dirname, '../../pyproject.toml'), 'utf8'))?.[1] ?? '';
if (releaseVersion === '') throw new Error('no version in pyproject.toml');
