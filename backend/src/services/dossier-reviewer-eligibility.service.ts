import { Op, type Transaction } from 'sequelize';
import { DepartmentMember, MemberRole, Product, ProductVersion, Role, TenantMember, TenantMemberStatus, User, type DataScope } from '../models';
import { AppError } from '../utils/http';
import objectAccess from './object-access.service';

const SCOPE_RANK: Record<DataScope, number> = { self: 1, assigned: 2, department: 3, department_tree: 4, all: 5 };

const REQUIRED_ACTIONS = ['read', 'review', 'confirm'] as const;

class DossierReviewerEligibilityService {
  async eligibleMemberIds(transaction?: Transaction, productVersionId?: string, memberId?: string): Promise<string[]> {
    const assignments = await MemberRole.findAll({ where: memberId ? { memberId } : {}, attributes: ['memberId', 'roleId'], transaction });
    const roles = await Role.findAll({ where: { id: { [Op.in]: [...new Set(assignments.map((item) => item.roleId))] } }, attributes: ['id', 'permissions', 'permissionScopes'], transaction });
    const byId = new Map(roles.map((role) => [role.id, role]));
    const scopesByMember = new Map<string, Record<string, DataScope>>();
    for (const assignment of assignments) {
      const role = byId.get(assignment.roleId);
      if (!role) continue;
      const scopes: Record<string, DataScope> = scopesByMember.get(assignment.memberId) ?? {};
      for (const action of REQUIRED_ACTIONS) {
        if (!role.permissions?.product_dossiers?.includes(action)) continue;
        const scope = role.permissionScopes?.product_dossiers?.[action] || 'all';
        if (!scopes[action] || SCOPE_RANK[scope] > SCOPE_RANK[scopes[action]]) scopes[action] = scope;
      }
      scopesByMember.set(assignment.memberId, scopes);
    }
    const candidateIds = [...scopesByMember]
      .filter(([, scopes]) => REQUIRED_ACTIONS.every((action) => scopes[action]))
      .map(([id]) => id);
    if (!productVersionId) return candidateIds;
    const version = await ProductVersion.findByPk(productVersionId, { transaction });
    if (!version) throw new AppError(404, 'NOT_FOUND', '产品版本不存在');
    const members = await TenantMember.findAll({ where: { id: { [Op.in]: candidateIds }, status: TenantMemberStatus.ACTIVE }, transaction });
    const activeUsers = new Set((await User.findAll({ where: { id: { [Op.in]: members.map((member) => member.userId) }, isActive: true }, attributes: ['id'], transaction })).map((user) => user.id));
    const activeMembers = members.filter((member) => activeUsers.has(member.userId));
    const departmentMembers = activeMembers.filter((member) =>
      Object.values(scopesByMember.get(member.id)!).some((scope) => scope === 'department' || scope === 'department_tree'));
    const departments = new Map<string, string[]>();
    if (departmentMembers.length) {
      const links = await DepartmentMember.findAll({
        where: { memberId: { [Op.in]: departmentMembers.map((member) => member.id) } },
        attributes: ['memberId', 'departmentId'], transaction,
      });
      for (const link of links) {
        const ids = departments.get(link.memberId) ?? [];
        ids.push(link.departmentId);
        departments.set(link.memberId, ids);
      }
    }
    const eligible: string[] = [];
    for (const member of activeMembers) {
      const scopes = scopesByMember.get(member.id)!;
      const candidate = {
        userId: member.userId, departmentIds: departments.get(member.id) ?? [],
        permissionScopes: { product_dossiers: scopes },
      } as NonNullable<Express.Request['user']>;
      const checked = new Set<DataScope>();
      let canAccess = true;
      for (const action of REQUIRED_ACTIONS) {
        // Assignment extends only assigned scope; other scopes must already cover this product.
        const scope = scopes[action];
        // productScope builds the same product predicate for actions with equal scope.
        if (scope === 'assigned' || scope === 'all' || checked.has(scope)) continue;
        checked.add(scope);
        const where = await objectAccess.productScope(candidate, 'product_dossiers', action);
        if (!await Product.findOne({ where: { id: version.productId, ...where }, transaction })) { canAccess = false; break; }
      }
      if (canAccess) eligible.push(member.id);
    }
    return eligible;
  }

  async excludedUserIds(productVersionId: string, actorId: string, transaction?: Transaction): Promise<string[]> {
    const version = await ProductVersion.findByPk(productVersionId, { transaction });
    const product = version ? await Product.findByPk(version.productId, { transaction }) : null;
    if (!product) throw new AppError(404, 'NOT_FOUND', '产品不存在');
    return [...new Set([actorId, product.ownerUserId].filter((id): id is string => Boolean(id)))];
  }

  async assertEligible(userId: string | null | undefined, productVersionId: string, actorId: string, transaction?: Transaction): Promise<void> {
    if (!userId) throw new AppError(400, 'VALIDATION_ERROR', '请在概览中指定档案审核人');
    if ((await this.excludedUserIds(productVersionId, actorId, transaction)).includes(userId)) {
      throw new AppError(400, 'VALIDATION_ERROR', '档案审核人不能是产品负责人或当前操作者');
    }
    const member = await TenantMember.findOne({ where: { userId, status: TenantMemberStatus.ACTIVE }, transaction });
    if (!member || !(await this.eligibleMemberIds(transaction, productVersionId, member.id)).includes(member.id)) {
      throw new AppError(400, 'VALIDATION_ERROR', '档案审核人必须是当前租户的在职成员，并具备档案读取、复核和确认权限');
    }
  }
}

export default new DossierReviewerEligibilityService();
