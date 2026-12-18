import { Op } from 'sequelize';
import { DepartmentMember, MemberRole, ProductVersion, Role, User } from '../src/models';
import eligibility from '../src/services/dossier-reviewer-eligibility.service';
import access from '../src/services/object-access.service';
import lookup from '../src/services/lookup.service';
import { afterEach, describe, expect, test, vi } from 'vitest';
import sequelize from '../src/config/database';
import {
  APP_COMPLIANCE_QUESTIONS,
  BASELINE_COMPLIANCE_QUESTIONS,
  PERSONAL_DATA_CATALOG_ITEMS,
  THIRD_PARTY_ASSESSMENT_ITEMS,
} from '../src/config/product-compliance-template-seed';
import {
  Department,
  Product,
  ProductComplianceDossier,
  ProductQuestionnaireTemplate,
  ProductType,
  TenantMember,
} from '../src/models';
import { PERMISSION_DEFINITIONS } from '../src/models/Role';
import auditLogService from '../src/services/audit-log.service';
import lookupService from '../src/services/lookup.service';
import objectAccessService from '../src/services/object-access.service';
import service from '../src/services/product-compliance.service';

const actor: any = {
  userId: 'user-1', username: 'owner', role: 'member', roleIds: ['role-1'], tenantId: 'tenant-1',
  permissions: { products: ['create', 'read'], product_dossiers: ['read', 'update', 'submit'] },
  permissionScopes: { products: { read: 'assigned' }, product_dossiers: { update: 'assigned' } },
  departmentIds: ['department-1'], primaryDepartmentId: 'department-1', isGlobalAdmin: false,
  mustChangePassword: false, tokenKind: 'tenant', sessionId: 'session-1',
};

describe('product compliance service', () => {
  afterEach(() => vi.restoreAllMocks());

  test('defines separate RBAC resources for products, dossiers and configuration', () => {
    expect(PERMISSION_DEFINITIONS.products).toEqual(['create', 'read', 'update', 'archive']);
    expect(PERMISSION_DEFINITIONS.product_dossiers).toContain('confirm');
    expect(PERMISSION_DEFINITIONS.product_compliance_config).toContain('retire');
  });

  test('embeds APP and SDK dossier template source data as system seed constants', () => {
    expect(BASELINE_COMPLIANCE_QUESTIONS).toHaveLength(10);
    expect(APP_COMPLIANCE_QUESTIONS).toHaveLength(27);
    expect(PERSONAL_DATA_CATALOG_ITEMS).toHaveLength(150);
    expect(THIRD_PARTY_ASSESSMENT_ITEMS.length).toBeGreaterThan(50);
    expect(APP_COMPLIANCE_QUESTIONS[0].stableKey).toMatch(/^app_check_/);
    expect(PERSONAL_DATA_CATALOG_ITEMS[0]).toEqual(expect.objectContaining({ name: '姓名', category: '基本个人信息' }));
  });

  test('creates a normalized product only with an active type and valid tenant owners', async () => {
    vi.spyOn(ProductType, 'findOne').mockResolvedValue({ id: 'type-1' } as any);
    vi.spyOn(Department, 'findOne').mockResolvedValue({ id: 'department-1' } as any);
    vi.spyOn(TenantMember, 'findOne').mockResolvedValue({ id: 'member-1' } as any);
    vi.spyOn(lookupService, 'assertOwners').mockResolvedValue();
    vi.spyOn(Product, 'findOne').mockResolvedValue(null);
    vi.spyOn(Product, 'create').mockImplementation(async (input: any) => ({ id: 'product-1', ...input }) as any);
    vi.spyOn(auditLogService, 'log').mockResolvedValue({} as any);

    const created = await service.createProduct({
      code: ' mobile_app ', name: '  移动应用  ', defaultProductTypeId: 'type-1',
      ownerUserId: 'user-1', ownerDepartmentId: 'department-1', description: null,
    }, actor);

    expect(created.code).toBe('MOBILE_APP');
    expect(created.name).toBe('移动应用');
    expect(auditLogService.log).toHaveBeenCalledWith(expect.objectContaining({ resourceType: 'product', resourceId: 'product-1' }));
  });

  test('rejects changes to content of an activated questionnaire template', async () => {
    vi.spyOn(ProductQuestionnaireTemplate, 'findByPk').mockResolvedValue({ id: 'template-1', status: 'active' } as any);
    await expect(service.updateTemplate('template-1', { name: '覆盖历史名称' }, actor))
      .rejects.toMatchObject({ code: 'TEMPLATE_IMMUTABLE', statusCode: 409 });
  });

  test('keeps product scope when filtering by another owner and keyword', async () => {
    const scope = { [Op.or]: [{ ownerUserId: actor.userId }, { createdBy: actor.userId }] };
    vi.spyOn(objectAccessService, 'productScope').mockResolvedValue(scope);
    const find = vi.spyOn(Product, 'findAndCountAll').mockResolvedValue({ rows: [], count: 0 } as any);
    await service.listProducts({ ownerUserId: 'other-user', keyword: 'APP' }, actor);
    const where: any = find.mock.calls[0][0]!.where;
    expect(where[Op.and][0]).toEqual(scope);
    expect(where[Op.and][1].ownerUserId).toBe('other-user');
    expect(where[Op.and][1][Op.or]).toHaveLength(2);
  });

  test('keeps product scope when filtering by dossier status', async () => {
    const scope = { ownerUserId: actor.userId };
    vi.spyOn(objectAccessService, 'productScope').mockResolvedValue(scope);
    const find = vi.spyOn(Product, 'findAll').mockResolvedValue([]);
    await service.listProducts({ dossierStatus: 'draft', ownerUserId: 'other-user' }, actor);
    expect((find.mock.calls[0][0]!.where as any)[Op.and]).toEqual([scope, { ownerUserId: 'other-user' }]);
  });

  test.each(['active', 'retired'])('does not let %s templates return to draft', async (status) => {
    vi.spyOn(ProductQuestionnaireTemplate, 'findByPk').mockResolvedValue({ id: 'template-1', status } as any);
    await expect(service.updateTemplate('template-1', { status: 'draft' }, actor))
      .rejects.toMatchObject({ code: 'TEMPLATE_IMMUTABLE', statusCode: 409 });
  });

  test('does not allow changing a published description', async () => {
    vi.spyOn(ProductQuestionnaireTemplate, 'findByPk').mockResolvedValue({ id: 'template-1', status: 'active' } as any);
    await expect(service.updateTemplate('template-1', { description: '覆盖历史说明' }, actor))
      .rejects.toMatchObject({ code: 'TEMPLATE_IMMUTABLE', statusCode: 409 });
  });

  test('prevents a submitter from reviewing their own dossier', async () => {
    const accessible = { id: 'dossier-1', lockVersion: 3 } as any;
    const locked = { id: 'dossier-1', lockVersion: 3, lifecycleStatus: 'pending_review', submittedBy: actor.userId, update: vi.fn() } as any;
    vi.spyOn(objectAccessService, 'dossierOrNotFound').mockResolvedValue(accessible);
    vi.spyOn(ProductComplianceDossier, 'findByPk').mockResolvedValue(locked);
    vi.spyOn(sequelize, 'transaction').mockImplementation(async (callback: any) => callback({ LOCK: { UPDATE: 'UPDATE' } }));

    await expect(service.returnForChanges('dossier-1', '需要补充', 3, actor))
      .rejects.toMatchObject({ code: 'SELF_REVIEW_FORBIDDEN', statusCode: 409 });
    expect(locked.update).not.toHaveBeenCalled();
  });

  test('rejects stale dossier updates before changing workflow state', async () => {
    vi.spyOn(objectAccessService, 'dossierOrNotFound').mockResolvedValue({ id: 'dossier-1', lockVersion: 4 } as any);
    vi.spyOn(sequelize, 'transaction').mockImplementation(async (callback: any) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    await expect(service.confirm('dossier-1', 'compliant', 3, { ...actor, userId: 'reviewer-1' }))
      .rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
  });
});

describe('explicit dossier reviewer assignment', () => {
  afterEach(() => vi.restoreAllMocks());

  test.each(['read', 'review', 'confirm'])('allows assigned reviewer for %s', async (action) => {
    vi.spyOn(ProductVersion, 'findAll').mockResolvedValue([]);
    const where: any = await access.dossierScope({ ...actor, permissionScopes: { product_dossiers: { [action]: 'assigned' } } }, action);
    if (action === 'read') expect(where[Op.or]).toContainEqual({ reviewerId: actor.userId });
    else expect(where).toEqual({ reviewerId: actor.userId });
  });

  test.each(['update', 'submit', 'revise'])('assignment does not grant %s access', async (action) => {
    vi.spyOn(ProductVersion, 'findAll').mockResolvedValue([]);
    const where: any = await access.dossierScope({ ...actor, permissionScopes: { product_dossiers: { [action]: 'assigned' } } }, action);
    expect(where[Op.or]).toBeUndefined();
    expect(where.productVersionId[Op.in]).toEqual([]);
  });

  test('queue combines reviewer filter with access scope rather than replacing it', async () => {
    const scope = { [Op.or]: [{ reviewerId: actor.userId }] };
    vi.spyOn(access, 'dossierScope').mockResolvedValue(scope);
    const find = vi.spyOn(ProductComplianceDossier, 'findAndCountAll').mockResolvedValue({ rows: [], count: 0 } as any);
    await service.listReviewQueue({ reviewerId: 'other' }, actor);
    expect((find.mock.calls[0][0]!.where as any)[Op.and]).toEqual([scope, { lifecycleStatus: 'pending_review', reviewerId: 'other' }]);
  });

  test('all scope preserves administrator access to legacy unassigned pending dossiers', async () => {
    expect(await access.dossierScope({ ...actor, permissionScopes: { product_dossiers: { review: 'all' } } }, 'review')).toEqual({});
  });

  test('merges reviewer permissions across roles and excludes incomplete sets', async () => {
    vi.spyOn(MemberRole, 'findAll').mockResolvedValue([{ memberId: 'full', roleId: 'a' }, { memberId: 'full', roleId: 'b' }, { memberId: 'partial', roleId: 'a' }] as any);
    vi.spyOn(Role, 'findAll').mockResolvedValue([{ id: 'a', permissions: { product_dossiers: ['read', 'review'] } }, { id: 'b', permissions: { product_dossiers: ['confirm'] } }] as any);
    expect(await eligibility.eligibleMemberIds()).toEqual(['full']);
  });

  test.each([
    ['assigned', true, true, true],
    ['department', true, false, false],
    ['department', true, true, true],
    ['self', true, false, false],
    ['assigned', false, true, false],
  ])('checks reviewer scope %s, active identity %s and product access %s', async (scope, active, accessible, expected) => {
    vi.spyOn(MemberRole, 'findAll').mockResolvedValue([{ memberId: 'reviewer-member', roleId: 'reviewer-role' }] as any);
    vi.spyOn(Role, 'findAll').mockResolvedValue([{
      id: 'reviewer-role', permissions: { product_dossiers: ['read', 'review', 'confirm'] },
      permissionScopes: { product_dossiers: { read: scope, review: scope, confirm: scope } },
    }] as any);
    vi.spyOn(ProductVersion, 'findByPk').mockResolvedValue({ productId: 'product' } as any);
    vi.spyOn(TenantMember, 'findAll').mockResolvedValue([{ id: 'reviewer-member', userId: 'reviewer' }] as any);
    vi.spyOn(User, 'findAll').mockResolvedValue(active ? [{ id: 'reviewer' }] as any : []);
    vi.spyOn(DepartmentMember, 'findAll').mockResolvedValue([{ memberId: 'reviewer-member', departmentId: 'department' }] as any);
    vi.spyOn(access, 'productScope').mockResolvedValue({ ownerDepartmentId: 'department' });
    vi.spyOn(Product, 'findOne').mockResolvedValue(accessible ? { id: 'product' } as any : null);
    expect(await eligibility.eligibleMemberIds(undefined, 'version')).toEqual(expected ? ['reviewer-member'] : []);
  });

  test('batches department lookups without sharing access between candidates', async () => {
    const members = ['a', 'b'].map((id) => ({ id, userId: 'user-' + id }));
    vi.spyOn(MemberRole, 'findAll').mockResolvedValue(members.map(({ id }) => ({ memberId: id, roleId: 'role' })) as any);
    vi.spyOn(Role, 'findAll').mockResolvedValue([{
      id: 'role', permissions: { product_dossiers: ['read', 'review', 'confirm'] },
      permissionScopes: { product_dossiers: { read: 'department', review: 'department', confirm: 'department' } },
    }] as any);
    vi.spyOn(ProductVersion, 'findByPk').mockResolvedValue({ productId: 'product' } as any);
    vi.spyOn(TenantMember, 'findAll').mockResolvedValue(members as any);
    vi.spyOn(User, 'findAll').mockResolvedValue(members.map(({ userId }) => ({ id: userId })) as any);
    const links = vi.spyOn(DepartmentMember, 'findAll').mockResolvedValue([
      { memberId: 'b', departmentId: 'other' }, { memberId: 'a', departmentId: 'owner' },
    ] as any);
    const products = vi.spyOn(Product, 'findOne').mockImplementation(async (options) =>
      (options!.where as any).ownerDepartmentId[Op.in].includes('owner') ? { id: 'product' } as Product : null);
    expect(await eligibility.eligibleMemberIds(undefined, 'version')).toEqual(['a']);
    expect(links).toHaveBeenCalledTimes(1);
    expect(links.mock.calls[0][0]?.where).toEqual({ memberId: { [Op.in]: ['a', 'b'] } });
    expect(products).toHaveBeenCalledTimes(2);
  });

  test.each([null, 'actor', 'owner', 'former'])('rejects missing, self, owner or inactive reviewer %s', async (reviewerId) => {
    vi.spyOn(ProductVersion, 'findByPk').mockResolvedValue({ productId: 'product' } as any);
    vi.spyOn(Product, 'findByPk').mockResolvedValue({ ownerUserId: 'owner' } as any);
    vi.spyOn(TenantMember, 'findOne').mockResolvedValue(null);
    await expect(eligibility.assertEligible(reviewerId, 'version', 'actor')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('rejects revoked permissions even for an active member', async () => {
    vi.spyOn(eligibility, 'excludedUserIds').mockResolvedValue(['actor', 'owner']);
    vi.spyOn(TenantMember, 'findOne').mockResolvedValue({ id: 'member' } as any);
    const check = vi.spyOn(eligibility, 'eligibleMemberIds').mockResolvedValue([]);
    await expect(eligibility.assertEligible('reviewer', 'version', 'actor')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(check).toHaveBeenCalledWith(undefined, 'version', 'member');
  });

  test('submit checks reviewer again before saving workflow state', async () => {
    const locked: any = { id: 'dossier', productVersionId: 'version', reviewerId: 'revoked', lockVersion: 1, lifecycleStatus: 'draft', update: vi.fn() };
    vi.spyOn(access, 'dossierOrNotFound').mockResolvedValue(locked);
    vi.spyOn(ProductComplianceDossier, 'findByPk').mockResolvedValue(locked);
    vi.spyOn(sequelize, 'transaction').mockImplementation(async (callback: any) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    vi.spyOn(eligibility, 'assertEligible').mockRejectedValue(new Error('revoked'));
    await expect(service.submit('dossier', 1, actor)).rejects.toThrow('revoked');
    expect(eligibility.assertEligible).toHaveBeenCalledWith('revoked', 'version', actor.userId, expect.anything());
    expect(locked.update).not.toHaveBeenCalled();
  });

  test('reviewer lookup requires a dossier and searches eligible reviewers beyond owner scope', async () => {
    await expect(lookup.list('personnel', { purpose: 'product-dossier-reviewer' }, actor)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    vi.spyOn(access, 'dossierOrNotFound').mockResolvedValue({ productVersionId: 'version' } as any);
    vi.spyOn(eligibility, 'eligibleMemberIds').mockResolvedValue(['reviewer-member']);
    vi.spyOn(eligibility, 'excludedUserIds').mockResolvedValue(['actor', 'owner']);
    const find = vi.spyOn(TenantMember, 'findAndCountAll').mockResolvedValue({ rows: [], count: 0 } as any);
    await lookup.list('personnel', { purpose: 'product-dossier-reviewer', contextId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, actor);
    const where: any = find.mock.calls[0][0]!.where;
    expect(where.id[Op.in]).toEqual(['reviewer-member']);
    expect(where.userId[Op.notIn]).toEqual(['actor', 'owner']);
    expect(where.status).toBe('active');
  });
});
