// Compile only the two patched metadata classes; preserve all other plugin entries.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const revision = 'aec0f81f607d3a1a74065255d8b2e5557854cbe0';
const sourceFiles = [
  ['common/src/main/java/dev/lavalink/youtube/clients/Web.java', '92b77007b5ef7f49404443c8f28cb8cace2299fd2719dd87f879bd9604f23450'],
  ['common/src/main/java/dev/lavalink/youtube/clients/skeleton/NonMusicClient.java', '1998be45fb623ab6abaf5998bf66a7dcd30a912afeeb4be62ba15de8152bf908'],
];
const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (!['--source', '--plugin', '--lavalink', '--output', '--java-home'].includes(key) || !process.argv[index + 1]) {
    throw Error('Usage: node build.cjs --source DIR --plugin ORIGINAL.jar --lavalink Lavalink.jar --output NEW_DIR [--java-home JDK_DIR]');
  }
  options[key] = path.resolve(process.argv[index + 1]);
}
for (const key of ['--source', '--plugin', '--lavalink', '--output']) {
  if (!options[key]) throw Error('Missing ' + key);
}
function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function verify(file, expected) {
  if (sha256(file) !== expected) throw Error('Input checksum mismatch: ' + path.basename(file));
}
verify(options['--plugin'], 'a2c1f0b9f56046e976f9b5065032be50e7aff43a12fba4c9a24f78782a9218a4');
verify(options['--lavalink'], '8cb801e591072c3689fafd71ccf571a95a4ead3cc35dfc045e157d763d89119a');
for (const [relative, hash] of sourceFiles) verify(path.join(options['--source'], relative), hash);

// Refuse to overwrite a previous build or any existing directory.
const output = options['--output'];
fs.mkdirSync(output);
const jdk = options['--java-home'] || process.env.JAVA_HOME;
const executable = name => jdk ? path.join(jdk, 'bin', name + (process.platform === 'win32' ? '.exe' : '')) : name;
function run(command, args, cwd = output) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: output }, maxBuffer: 8 * 1024 * 1024 });
}
const stagedSource = path.join(output, 'source');
for (const [relative] of sourceFiles) {
  const target = path.join(stagedSource, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(options['--source'], relative), target);
}
run('git', ['apply', '--check', path.join(__dirname, 'playlist-metadata.patch')], stagedSource);
run('git', ['apply', path.join(__dirname, 'playlist-metadata.patch')], stagedSource);
for (const [relative, originalHash] of sourceFiles) {
  if (sha256(path.join(stagedSource, relative)) === originalHash) throw Error('Patch was not applied: ' + relative);
}
run(executable('jar'), ['xf', options['--lavalink'], 'BOOT-INF/lib']);
const dependencies = path.join(output, 'BOOT-INF/lib', '*');
const classes = path.join(output, 'classes');
fs.mkdirSync(classes);
const classpath = [options['--plugin'], dependencies].join(path.delimiter);
run(executable('javac'), ['--release', '8', '-encoding', 'UTF-8', '-sourcepath', '', '-cp', classpath,
  '-d', classes, ...sourceFiles.map(([relative]) => path.join(stagedSource, relative))]);
const candidate = path.join(output, 'youtube-plugin-' + revision + '-playlist-fix.jar');
fs.copyFileSync(options['--plugin'], candidate);
run(executable('jar'), ['uf', candidate, '-C', classes, '.']);
const testClasses = path.join(output, 'tests');
fs.mkdirSync(testClasses);
const testClasspath = [candidate, dependencies].join(path.delimiter);
run(executable('javac'), ['--release', '8', '-encoding', 'UTF-8', '-cp', testClasspath,
  '-d', testClasses, path.join(__dirname, 'PlaylistParserTest.java')]);
process.stdout.write(run(executable('java'), ['-cp', [testClasses, testClasspath].join(path.delimiter),
  'PlaylistParserTest', options['--plugin'], candidate]));
const report = { upstreamRevision: revision, artifact: candidate, sha256: sha256(candidate),
  changedClasses: ['dev/lavalink/youtube/clients/Web.class', 'dev/lavalink/youtube/clients/skeleton/NonMusicClient.class'],
  parserTests: 'passed', playbackTested: false, productionChanged: false };
fs.writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
