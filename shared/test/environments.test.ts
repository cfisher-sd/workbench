import { describe, expect, it } from 'vitest';
import { elapsedSeconds, parseEnvFile, parseRunConfig, sparseSummary } from '../environments.ts';

const XML = `<component name="ProjectRunConfigurationManager">
  <configuration default="false" name="CubeService.Local (Shop RunLocal)" type="DotNetProject" factoryName=".NET Project">
    <option name="EXE_PATH" value="$PROJECT_DIR$/Services/App/bin/Debug/net10.0/App" />
    <option name="PROGRAM_PARAMETERS" value="--x &quot;y&quot;" />
    <option name="WORKING_DIRECTORY" value="$PROJECT_DIR$/Services/App/bin/Debug/net10.0" />
    <option name="PASS_PARENT_ENVS" value="1" />
    <envs>
      <env name="Secret__Key" value="abc" />
    </envs>
    <!-- <option name="ENV_FILE_PATHS" value="$PROJECT_DIR$/commented.env" /> -->
    <option name="ENV_FILE_PATHS" value="$PROJECT_DIR$/ShopServices/.env.local" />
    <option name="PROJECT_PATH" value="$PROJECT_DIR$/Services/App/App.csproj" />
  </configuration>
</component>`;

describe('parseRunConfig', () => {
  it('reads a Rider .NET project configuration, with $PROJECT_DIR$ filled in', () => {
    expect(parseRunConfig(XML, '/r/Backend/')).toEqual({
      name: 'CubeService.Local (Shop RunLocal)',
      project: '/r/Backend/Services/App/App.csproj',
      exe: '/r/Backend/Services/App/bin/Debug/net10.0/App',
      workDir: '/r/Backend/Services/App/bin/Debug/net10.0',
      args: '--x "y"',
      envs: { Secret__Key: 'abc' },
      envFiles: ['/r/Backend/ShopServices/.env.local'],
      passParentEnvs: true,
    });
    expect(parseRunConfig(XML.replace('DotNetProject', 'NodeJS'), '/r')).toBeNull();
  });
});

describe('parseEnvFile', () => {
  it('reads KEY=VALUE lines', () => {
    expect(parseEnvFile('# c\nA=1\nexport B="two words"\nC=\'x\' \nD=3 # note\n\nnope\n')).toEqual({ A: '1', B: 'two words', C: 'x', D: '3' });
  });
});

describe('elapsedSeconds', () => {
  it('reads ps etime', () => {
    expect(elapsedSeconds('01:41')).toBe(101);
    expect(elapsedSeconds('02:03:04')).toBe(7384);
    expect(elapsedSeconds('1-00:00:01')).toBe(86401);
    expect(elapsedSeconds('x')).toBeNull();
  });
});

describe('sparseSummary', () => {
  it('says what a checkout holds', () => {
    expect(sparseSummary(null)).toBe('Full checkout: the whole repo.');
    expect(sparseSummary(['/*', '!/CubeUnity/Assets/Cards/', '!/CubeUnity/Assets/Baked/Cards/', '/CubeUnity/Assets/Baked/Cards/*_01/'])).toBe('Sparse checkout: all but CubeUnity/Assets/Cards, CubeUnity/Assets/Baked/Cards.');
    expect(sparseSummary(['Backend', 'Tools/'])).toBe('Sparse checkout: only Backend, Tools (and the files at the root).');
    expect(sparseSummary([])).toBe('Sparse checkout: only the files at the root.');
  });
});
