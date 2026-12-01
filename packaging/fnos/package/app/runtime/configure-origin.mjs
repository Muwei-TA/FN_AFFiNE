import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

const [file, input] = process.argv.slice(2);
const value = input.trim();

if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
  throw new Error('The AFFiNE address must be an HTTP(S) origin.');
}

const url = new URL(value);
if (
  url.username ||
  url.password ||
  url.pathname !== '/' ||
  url.search ||
  url.hash
) {
  throw new Error('The AFFiNE address may only contain a scheme, host and port.');
}

const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
config.server = { ...config.server, externalUrl: url.origin };

mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
const temporary = `${file}.${process.pid}.tmp`;
writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, {
  mode: 0o600,
  flag: 'wx',
});
renameSync(temporary, file);
