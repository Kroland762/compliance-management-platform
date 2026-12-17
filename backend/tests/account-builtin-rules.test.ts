import { describe, expect, it } from 'vitest';
import { builtinRules, buildBuiltinConditionLogic } from '../src/services/account/builtinRules';

describe('account audit built-in rules', () => {
  it('defines four distinct rules with executable conditions and a safe date-rule default', () => {
    expect(builtinRules.map((rule) => rule.builtinKey)).toEqual([
      'LONG_INACTIVE', 'NO_MFA', 'HIGH_PRIV_NO_MFA', 'ABNORMAL_CREATE_TIME',
    ]);
    expect(builtinRules.find((rule) => rule.builtinKey === 'ABNORMAL_CREATE_TIME')?.isActive).toBe(false);
    for (const rule of builtinRules) {
      expect(buildBuiltinConditionLogic(rule.builtinKey, rule.paramsConfig)).toMatchObject({ operator: 'AND' });
    }
  });

  it('rebuilds configurable conditions from saved parameters', () => {
    expect(buildBuiltinConditionLogic('LONG_INACTIVE', { days: 90 })).toMatchObject({
      conditions: [{ field: 'lastLoginTime', value: 90 }, {}],
    });
    expect(buildBuiltinConditionLogic('HIGH_PRIV_NO_MFA', { keywords: ['root', 'owner'] })).toMatchObject({
      conditions: [{}, { field: 'accountPermission', value: ['root', 'owner'] }],
    });
    expect(buildBuiltinConditionLogic('ABNORMAL_CREATE_TIME', { thresholdDate: '2025-01-01' })).toMatchObject({
      conditions: [{}, { field: 'createdTime', value: '2025-01-01' }],
    });
    expect(() => buildBuiltinConditionLogic('ABNORMAL_CREATE_TIME', { thresholdDate: '2025-02-30' })).toThrow();
    expect(() => buildBuiltinConditionLogic('HIGH_PRIV_NO_MFA', { keywords: [] })).toThrow();
  });
});
