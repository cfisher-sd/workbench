import { describe, expect, it } from 'vitest';
import { lingerKind, tickedByDefault } from '../lingering.ts';

const U = 'CubeUnity';

describe('lingerKind', () => {
  it('calls TextMeshPro font assets and render-queue-only materials noise', () => {
    expect(lingerKind('CubeUnity/Assets/Art/BundledInApp-StartingAssets/HelveticaNeue SDF.asset', { touched: false, unityProject: U }).kind).toBe('noise');
    expect(lingerKind('CubeUnity/Assets/Art/Fonts/Branded/SF Pro - DO NOT USE/SF-Pro SDF.asset', { touched: false, unityProject: U }).kind).toBe('noise');
    expect(lingerKind('CubeUnity/Assets/Art/Fonts/Header/Header SDF - VariantName.mat', { touched: false, unityProject: U, changed: ['  m_CustomRenderQueue: -1', '  m_CustomRenderQueue: 3008'] }).kind).toBe('noise');
  });

  it('is unsure of other Unity assets, a material with more than its render queue changed, and files outside Unity', () => {
    expect(lingerKind('CubeUnity/Assets/Data/Localization/Tables/UI/UI Shared Data.asset', { touched: false, unityProject: U }).kind).toBe('unsure');
    expect(lingerKind('CubeUnity/Assets/Art/Fonts/Header/Header.mat', { touched: false, unityProject: U, changed: ['  m_CustomRenderQueue: 3008', '  _Color: {r: 1}'] }).kind).toBe('unsure');
    expect(lingerKind('CubeUnity/Assets/Art/Fonts/Header/Header.mat', { touched: false, unityProject: U }).kind).toBe('unsure');
    expect(lingerKind('Websites/logo.png', { touched: false, unityProject: U }).kind).toBe('unsure');
  });

  it('treats anything its branch changed, and code or data, as maybe work', () => {
    expect(lingerKind('CubeUnity/Assets/Art/HelveticaNeue SDF.asset', { touched: true, unityProject: U }).kind).toBe('work');
    expect(lingerKind('CubeUnity/Assets/Code/Tooltip.cs', { touched: false, unityProject: U }).kind).toBe('work');
    expect(lingerKind('data/Cards/cards.json', { touched: false, unityProject: U }).kind).toBe('work');
  });

  it('ticks only noise to throw away', () => {
    expect([tickedByDefault({ kind: 'noise' }), tickedByDefault({ kind: 'unsure' }), tickedByDefault({ kind: 'work' })]).toEqual([true, false, false]);
  });
});
