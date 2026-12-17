export const builtinRules = [
  {
    builtinKey: 'LONG_INACTIVE',
    name: '长期未登录',
    description: '检测超过设定天数未登录且未停用的账户。',
    severity: 'MEDIUM',
    isActive: true,
    paramsConfig: { days: 180 },
  },
  {
    builtinKey: 'NO_MFA',
    name: '未启用 MFA',
    description: '检测明确记录为未启用多因素认证的账户。',
    severity: 'MEDIUM',
    isActive: true,
    paramsConfig: {},
  },
  {
    builtinKey: 'HIGH_PRIV_NO_MFA',
    name: '高权限账户未启用 MFA',
    description: '检测权限字段包含高权限关键词且未启用多因素认证的账户。',
    severity: 'HIGH',
    isActive: true,
    paramsConfig: { keywords: ['admin', 'root', 'superadmin', 'owner'] },
  },
  {
    builtinKey: 'ABNORMAL_CREATE_TIME',
    name: '异常创建时间',
    description: '检测早于设定系统上线日期创建的账户；启用前请确认该日期。',
    severity: 'MEDIUM',
    isActive: false,
    paramsConfig: { thresholdDate: '2023-01-01' },
  },
] as const;

export function buildBuiltinConditionLogic(builtinKey: string, paramsConfig: Record<string, unknown>): object | null {
  switch (builtinKey) {
    case 'LONG_INACTIVE': {
      const days = Number(paramsConfig.days);
      if (!Number.isInteger(days) || days < 1) throw new Error('未登录天数必须为正整数');
      return { operator: 'AND', conditions: [
        { field: 'lastLoginTime', operator: 'lt_days', value: days },
        { field: 'accountStatus', operator: 'neq', value: 'disabled' },
      ] };
    }
    case 'NO_MFA':
      return { operator: 'AND', conditions: [{ field: 'mfaEnabled', operator: 'eq', value: false }] };
    case 'HIGH_PRIV_NO_MFA': {
      const keywords = paramsConfig.keywords;
      if (!Array.isArray(keywords) || !keywords.length || keywords.some((value) => typeof value !== 'string' || !value.trim())) {
        throw new Error('高权限关键词至少需要一个非空字符串');
      }
      return { operator: 'AND', conditions: [
        { field: 'mfaEnabled', operator: 'eq', value: false },
        { field: 'accountPermission', operator: 'contains_any', value: keywords.map((value) => value.trim()) },
      ] };
    }
    case 'ABNORMAL_CREATE_TIME': {
      const thresholdDate = paramsConfig.thresholdDate;
      const parsedDate = typeof thresholdDate === 'string' ? new Date(`${thresholdDate}T00:00:00Z`) : null;
      if (typeof thresholdDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(thresholdDate)
        || !parsedDate || Number.isNaN(parsedDate.getTime())
        || parsedDate.toISOString().slice(0, 10) !== thresholdDate) {
        throw new Error('系统上线日期必须是有效的 YYYY-MM-DD 日期');
      }
      return { operator: 'AND', conditions: [
        { field: 'createdTime', operator: 'is_not_null' },
        { field: 'createdTime', operator: 'lt_date', value: thresholdDate },
      ] };
    }
    default:
      return null;
  }
}
