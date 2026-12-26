import { describe, expect, it } from 'vitest';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, localModelSlug } from '../proxy/modelCatalog';
import { resolveConfiguredSubagentModel, enabledSubagentModelHints } from '../proxy/subagentModels';

const model = (name: string, enabled = true): CustomModel => ({
  name,
  enabled,
  displayName: 'Same visible label',
  description: '',
  provider: 'openai',
  apiUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  externalModelName: 'shared-upstream',
});

describe('configured subagent model selection', () => {
  it('keeps effort variants distinct despite identical display and external names', () => {
    const models = [model('models/medium'), model('models/high')];
    for (const entry of models) {
      expect(resolveConfiguredSubagentModel(models, entry.name)).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, localModelSlug(entry))).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, `models/${catalogModelSlug(entry, models)}`)).toBe(entry);
    }
    expect(resolveConfiguredSubagentModel(models, 'Same visible label')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, 'custom-shared-upstream')).toBeUndefined();
  });

  it('does not let a looser name match make a unique catalog alias ambiguous', () => {
    const qwen = { ...model('models/qwen'), displayName: 'Qwen coder', externalModelName: 'qwen3-coder' };
    const local = { ...model('models/local'), displayName: 'Local', externalModelName: 'coder' };
    const models = [qwen, local];
    expect(resolveConfiguredSubagentModel(models, 'custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'models/custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'coder')).toBe(local);
  });

  it('falls back to display or upstream names, then to the last path segment', () => {
    const omni = {
      ...model('models/custom/openrouter/omni-intelligent'),
      displayName: 'Omni',
      externalModelName: 'openrouter/omni-intelligent',
    };
    const other = { ...model('models/other'), displayName: 'Other', externalModelName: 'other-model' };
    const models = [omni, other];
    expect(resolveConfiguredSubagentModel(models, 'Omni')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'openrouter/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'models/custom/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'intelligent')).toBeUndefined();
  });

  it('resolves @ aliases from addon settings and never matches an unknown one by name', () => {
    const high = { ...model('models/high'), displayName: '@review' };
    const models = [high, model('models/off', false)];
    const aliases = { '@review': 'models/high', '@off': 'models/off', '@missing': 'models/none' };
    expect(resolveConfiguredSubagentModel(models, '@review', aliases)).toBe(high);
    expect(resolveConfiguredSubagentModel(models, '@review')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, '@off', aliases)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, '@missing', aliases)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, '@toString', aliases)).toBeUndefined();
  });

  it('rejects disabled entries and gives exact saved names priority over another entry alias', () => {
    const first = model('models/first');
    const disabled = model(`models/${localModelSlug(first)}`, false);
    const models = [first, disabled];
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, localModelSlug(disabled))).toBeUndefined();
    disabled.enabled = true;
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBe(disabled);
  });

  it('case-insensitive matching on displayName, externalModelName, and name', () => {
    const qwen = {
      ...model('models/qwen4-35b-a3b-uncensored-ad-iq2_xxs'),
      displayName: 'Qwen4-35B-A3B-Uncensored-AD-IQ2_XXS',
      externalModelName: 'qwen4-35b-a3b-uncensored-ad-iq2_xxs',
    };
    const models = [qwen];
    expect(resolveConfiguredSubagentModel(models, 'qwen4-35b-a3b-uncensored-ad-iq2_xxs')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'Qwen4-35B-A3B-Uncensored-AD-IQ2_XXS')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'QWEN4-35B-A3B-UNCENSORED-AD-IQ2_XXS')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'models/qwen4-35b-a3b-uncensored-ad-iq2_xxs')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'MODELS/QWEN4-35B-A3B-UNCENSORED-AD-IQ2_XXS')).toBe(qwen);
  });

  it('slug-normalized matching across _ / - / spaces and optional custom- prefix', () => {
    const qwen = {
      ...model('models/qwen4-35b-a3b-uncensored-ad-iq2_xxs'),
      displayName: 'Qwen4 35B',
      externalModelName: 'qwen4-35b-a3b-uncensored-ad-iq2_xxs',
    };
    const models = [qwen];
    expect(resolveConfiguredSubagentModel(models, 'qwen4-35b-a3b-uncensored-ad-iq2-xxs')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'custom-qwen4-35b')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'Qwen4-35B')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'qwen4 35b a3b uncensored ad iq2 xxs')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'custom-Qwen4-35B')).toBe(qwen);
  });

  it('effort-group fallbackModelDisplayName matching', () => {
    const effortModel: CustomModel = {
      ...model('models/effort-high'),
      effortGroup: {
        id: 'my-group',
        displayName: 'My Group',
        suffix: 'high',
        label: 'High',
      },
      displayName: '',
      externalModelName: 'effort-model-high',
    };
    const models = [effortModel];
    // fallbackModelDisplayName for effort group returns "My Group (High)"
    expect(resolveConfiguredSubagentModel(models, 'My Group (High)')).toBe(effortModel);
    expect(resolveConfiguredSubagentModel(models, 'my-group-high')).toBe(effortModel);
    expect(resolveConfiguredSubagentModel(models, 'custom-my-group-high')).toBe(effortModel);
  });

  it('ambiguous case-insensitive/normalized matches still return undefined', () => {
    const modelA = { ...model('models/model-a'), displayName: 'Same Name', externalModelName: 'model-a' };
    const modelB = { ...model('models/model-b'), displayName: 'Same Name', externalModelName: 'model-b' };
    const models = [modelA, modelB];
    // Case-insensitive displayName match is ambiguous
    expect(resolveConfiguredSubagentModel(models, 'same name')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, 'SAME NAME')).toBeUndefined();
    // Slug-normalized match on displayName is ambiguous
    expect(resolveConfiguredSubagentModel(models, 'same-name')).toBeUndefined();
  });

  it('enabledSubagentModelHints excludes disabled models', () => {
    const enabled = model('models/enabled', true);
    const disabled = model('models/disabled', false);
    const models = [enabled, disabled];
    const hints = enabledSubagentModelHints(models);
    expect(hints.length).toBe(1);
    expect(hints[0].name).toBe('models/enabled');
    expect(hints[0].displayName).toBe('Same visible label');
  });
});