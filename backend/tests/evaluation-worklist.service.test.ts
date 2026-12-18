import { afterEach, describe, expect, test, vi } from 'vitest';
import { Op } from 'sequelize';
import { QuestionItem } from '../src/models';
import evaluationService from '../src/services/evaluation.service';
import objectAccessService from '../src/services/object-access.service';
import { parseEvaluationWorklist } from '../src/utils/evaluation-filters';

const actor = { userId: 'me' } as any;
const scope = { assignedTo: { [Op.in]: ['me', 'visible-colleague'] } };
const aggregates = [
  { name: 'Z先出现域', allTotal: '1', toFill: '0', returned: '1', toSubmit: '0' },
  { name: 'A后出现域', allTotal: '3', toFill: '1', returned: '0', toSubmit: '1' },
  { name: '无本人待办域', allTotal: '1', toFill: '0', returned: '0', toSubmit: '0' },
  { name: '', allTotal: '1', toFill: '1', returned: '0', toSubmit: '0' },
];

function setup() {
  vi.spyOn(objectAccessService, 'taskOrNotFound').mockResolvedValue({ columnSchemaSnapshot: [] } as any);
  vi.spyOn(objectAccessService, 'evaluationScope').mockResolvedValue(scope);
  const all = vi.spyOn(QuestionItem, 'findAll').mockResolvedValue(aggregates as any);
  vi.spyOn(QuestionItem, 'count').mockResolvedValue(6);
  const page = vi.spyOn(QuestionItem, 'findAndCountAll').mockResolvedValue({ rows: [], count: 1 } as any);
  return { all, page };
}

describe('personal evaluation worklist', () => {
  afterEach(() => vi.restoreAllMocks());

  test('counts scoped rows independently of pagination and retains domain order and zero-personal domains', async () => {
    const { all } = setup();
    const result = await evaluationService.list('task', { worklist: 'mine', page: 2, pageSize: 1 }, actor);
    expect(result.summary.worklist).toEqual({
      counts: { to_fill: 2, returned: 1, to_submit: 1 },
      domains: [
        { name: 'Z先出现域', total: 1, counts: { to_fill: 0, returned: 1, to_submit: 0 } },
        { name: 'A后出现域', total: 2, counts: { to_fill: 1, returned: 0, to_submit: 1 } },
        { name: '无本人待办域', total: 0, counts: { to_fill: 0, returned: 0, to_submit: 0 } },
        { name: '', total: 1, counts: { to_fill: 1, returned: 0, to_submit: 0 } },
      ],
    });
    const options: any = all.mock.calls[0][0];
    expect(options.where[Op.and]).toEqual([{ taskId: 'task' }, scope]);
    expect(options.limit).toBe(2001);
    expect(options.group[0].fn).toBe('COALESCE');
    expect(options.order[0].val).toBe('"firstRowKey" ASC');
    expect(options.attributes[5][0].val).toContain('MIN(ARRAY[');
    expect(options.attributes).not.toContain('currentStatusDescription');
    expect(options.attributes[2][0].val).toContain('COUNT(*) FILTER');
    expect(options.attributes[2][0].val).toContain('"assignedTo" =');
    expect(options.attributes[2][0].val).toContain('NOT ("currentStatusDescription" IS NOT NULL');
  });

  test.each(['to_fill', 'returned', 'to_submit'] as const)('category %s filters rows without narrowing summary counts or domains', async (category) => {
    const { all, page } = setup();
    const result = await evaluationService.list('task', { worklist: 'mine', pendingCategory: category, worklistDomain: 'A后出现域' }, actor);
    expect(result.summary.worklist?.counts).toEqual({ to_fill: 2, returned: 1, to_submit: 1 });
    expect(result.summary.worklist?.domains).toHaveLength(4);
    expect(result.summary.worklist?.domains.reduce((sum, domain) => sum + domain.total, 0)).toBe(category === 'to_fill' ? 2 : 1);
    expect((all.mock.calls[0][0] as any).where[Op.and]).toEqual([{ taskId: 'task' }, scope]);
    const clauses = (page.mock.calls[0][0] as any).where[Op.and];
    expect(clauses).toContainEqual(scope);
    expect(clauses).toContainEqual({ assignedTo: 'me' });
    expect(clauses).toContainEqual({ controlDomain: 'A后出现域' });
    expect(clauses).toContainEqual({ workflowStatus: category === 'returned' ? 'returned' : { [Op.in]: ['pending', 'in_progress'] } });
    if (category === 'to_fill') expect(clauses).toContainEqual({ [Op.or]: [{ currentStatusDescription: null }, { currentStatusDescription: '' }] });
    if (category === 'to_submit') expect(clauses).toContainEqual({ currentStatusDescription: { [Op.ne]: '', [Op.not]: null } });
  });

  test('all mode preserves visible rows and personal counts; null domain is independently pageable', async () => {
    const { page } = setup();
    const result = await evaluationService.list('task', { worklist: 'all', worklistDomain: '' }, actor);
    expect(result.summary.worklist?.domains.reduce((sum, domain) => sum + domain.total, 0)).toBe(6);
    expect((page.mock.calls[0][0] as any).where[Op.and]).toEqual([
      { taskId: 'task' }, scope, { [Op.or]: [{ controlDomain: null }, { controlDomain: '' }] },
    ]);
  });

  test('search and existing filters restrict summary as well as row queries', async () => {
    const { all, page } = setup();
    await evaluationService.list('task', { worklist: 'mine', q: '查询', filters: JSON.stringify({ controlDomains: ['A后出现域'] }) }, actor);
    const summaryClauses = (all.mock.calls[0][0] as any).where[Op.and];
    expect(summaryClauses).toContainEqual({ controlDomain: { [Op.in]: ['A后出现域'] } });
    expect(summaryClauses.some((clause: any) => clause[Op.or]?.[0]?.sequenceNumber?.[Op.iLike] === '%查询%')).toBe(true);
    expect((page.mock.calls[0][0] as any).where[Op.and].slice(0, summaryClauses.length)).toEqual(summaryClauses);
  });

  test('filters retain zero-match domain titles and assessment order when earliest rows no longer match', async () => {
    const { all } = setup();
    all.mockResolvedValueOnce([
      { name: 'A后出现域', allTotal: '1', toFill: '0', returned: '0', toSubmit: '1' },
      { name: 'Z先出现域', allTotal: '1', toFill: '0', returned: '1', toSubmit: '0' },
    ] as any).mockResolvedValueOnce(aggregates as any);
    const result = await evaluationService.list('task', { worklist: 'mine', q: 'selected' }, actor);
    expect(result.summary.worklist?.domains.map((domain) => [domain.name, domain.total])).toEqual([
      ['Z先出现域', 1], ['A后出现域', 1], ['无本人待办域', 0], ['', 0],
    ]);
    expect(result.summary.worklist?.counts).toEqual({ to_fill: 0, returned: 1, to_submit: 1 });
    const skeletonOptions = all.mock.calls[1][0] as any;
    expect(skeletonOptions.where[Op.and]).toEqual([{ taskId: 'task' }, scope]);
    expect(skeletonOptions.group[0].fn).toBe('COALESCE');
    expect(skeletonOptions.attributes[1][0].val).toContain('MIN(ARRAY[');
    expect(skeletonOptions.order[0].val).toBe('"firstRowKey" ASC');
    expect(skeletonOptions.limit).toBe(2001);
  });

  test('rejects excessive domains before materializing an unbounded response', async () => {
    const { all, page } = setup();
    all.mockResolvedValueOnce(Array.from({ length: 2001 }, (_, index) => ({
      name: `domain-${index}`, allTotal: '1', toFill: '1', returned: '0', toSubmit: '0',
    })) as any);
    await expect(evaluationService.list('task', { worklist: 'mine', pageSize: 1 }, actor))
      .rejects.toMatchObject({ statusCode: 422, code: 'WORKLIST_DOMAIN_LIMIT_EXCEEDED' });
    expect(page).not.toHaveBeenCalled();
  });

  test('also bounds the unfiltered domain titles retained under a search', async () => {
    const { all, page } = setup();
    all.mockResolvedValueOnce([] as any).mockResolvedValueOnce(Array.from({ length: 2001 }, (_, index) => ({
      name: `domain-${index}`, firstRowKey: [String(index)],
    })) as any);
    await expect(evaluationService.list('task', { worklist: 'mine', q: 'no-match' }, actor))
      .rejects.toMatchObject({ statusCode: 422, code: 'WORKLIST_DOMAIN_LIMIT_EXCEEDED' });
    expect(page).not.toHaveBeenCalled();
  });

  test('presence and asset filters use correlated SQL without collecting task row IDs', async () => {
    const { all, page } = setup();
    const filters = { assetIds: ['00000000-0000-0000-0000-000000000001'], evidence: 'absent', history: 'present' };
    await evaluationService.list('task', { worklist: 'mine', filters: JSON.stringify(filters) }, actor);
    expect(all).toHaveBeenCalledTimes(2);
    const summaryClauses = (all.mock.calls[0][0] as any).where[Op.and];
    const pageClauses = (page.mock.calls[0][0] as any).where[Op.and];
    const presenceClauses = summaryClauses.filter((clause: any) => typeof clause.val === 'string');
    expect(presenceClauses).toHaveLength(3);
    expect(presenceClauses[0].val).toContain('EXISTS (SELECT 1 FROM "evaluation_assets"');
    expect(presenceClauses[1].val).toContain('NOT (EXISTS (SELECT 1 FROM "evidence_files"');
    expect(presenceClauses[2].val).toContain('EXISTS (SELECT 1 FROM "evaluation_history_links"');
    expect(pageClauses.slice(0, summaryClauses.length)).toEqual(summaryClauses);
    expect(all.mock.calls.every(([options]) => (options as any).group?.[0]?.fn === 'COALESCE')).toBe(true);
  });

  test('quotes asset filter values before adding them to the correlated query', async () => {
    const { page } = setup();
    await evaluationService.list('task', {
      worklist: 'all', filters: JSON.stringify({ assetIds: ["x' OR TRUE --"] }),
    }, actor);
    const assetClause = (page.mock.calls[0][0] as any).where[Op.and][2].val;
    expect(assetClause).toContain("'x'' OR TRUE --'");
  });

  test('legacy requests do not add summary queries', async () => {
    const { all } = setup();
    const result = await evaluationService.list('task', {}, actor);
    expect(all).not.toHaveBeenCalled();
    expect(result.summary).toEqual({ unfilteredTotal: 6 });
  });

  test.each([
    { worklist: 'invalid' }, { worklist: ['mine'] }, { worklist: 'mine', pendingCategory: 'invalid' },
    { worklist: 'mine', worklistDomain: [] }, { pendingCategory: 'to_fill' },
  ])('rejects malformed worklist options %#', (query) => {
    expect(() => parseEvaluationWorklist(query)).toThrow();
  });
});
