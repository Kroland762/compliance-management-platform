import {identify} from '../services/risk-identification.service';
import * as reviews from '../services/risk-review.service';
import { mutation } from '../utils/workflow-mutation';
import * as scoring from '../services/risk-scoring.service';
import { riskSummary } from '../services/risk-dashboard.service';
import { Router, Request, Response } from 'express';
import { authenticate, authorize, authorizeAny } from '../middlewares/auth';
import riskDomainService from '../services/risk-domain.service';
import { asyncHandler } from '../utils/http';
import remediationService from '../services/remediation.service';
import { parseExpectedLockVersion } from '../utils/optimistic-lock';

const router = Router();
router.use(authenticate);

router.get('/', authorize('risks', 'read'), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await riskDomainService.list(req.query, req.user!) });
}));

router.get('/summary', authorize('risks', 'read'), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await riskSummary(req.user!) });
}));

const readRisk = authorize('risks', 'read');
router.get('/identification',readRisk,asyncHandler(async(req,res)=>{
  res.json({success:true,data:await identify(req.query,req.user!)});
}));
router.get('/scoring-model', readRisk, asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await scoring.currentModel() });
}));
router.put('/scoring-model', readRisk, authorize('settings', 'update'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await scoring.publishModel(req.body, req.user!, parseExpectedLockVersion(req)) });
}));
router.get('/:id/assessments', readRisk, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await scoring.history(req.params.id, req.user!, req.query.before as string | undefined) });
}));
router.post('/:id/assessments', readRisk, authorize('risks', 'update'), asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await scoring.assess(req.params.id, req.body, req.user!, parseExpectedLockVersion(req)) });
}));

const acceptRisk = authorize('risks','accept');
router.get('/reviews', readRisk, acceptRisk, asyncHandler(async(req,res)=>{
 res.json({success:true,data:await reviews.queue(req.user!,req.query)});
}));
router.get('/:id/reviews',readRisk,acceptRisk,asyncHandler(async(req,res)=>{
 res.json({success:true,data:await reviews.history(req.params.id,req.user!)});
}));
router.post('/:id/accept',readRisk,acceptRisk,mutation('risk.accept',async(req,tx)=>
 reviews.change(req.params.id,req.user!,parseExpectedLockVersion(req),req.body,tx)));
router.get('/:id', authorize('risks', 'read'), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await riskDomainService.detail(req.params.id, req.user!) });
}));

router.post('/', authorize('risks', 'create'), asyncHandler(async (req: Request, res: Response) => {
  const risk = await riskDomainService.create(req.body, req.user!, req.header('Idempotency-Key'));
  res.status(201).json({ success: true, data: risk });
}));

router.post('/from-findings', authorize('findings', 'escalate'), asyncHandler(async (req: Request, res: Response) => {
  const risk = await riskDomainService.createFromFindings(req.body, req.user!, req.header('Idempotency-Key'));
  res.status(201).json({ success: true, data: risk });
}));

router.patch('/:id', authorize('risks', 'update'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.update(req.params.id, req.body, req.user!, parseExpectedLockVersion(req)),
  });
}));

router.put('/:id/reviewer', authorize('risks', 'assign'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.assignReviewer(
      req.params.id,
      req.body.reviewerUserId,
      req.user!,
      parseExpectedLockVersion(req),
    ),
  });
}));

router.put('/:id/sources', authorize('risks', 'update'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.replaceSources(
      req.params.id,
      req.body.sources,
      req.user!,
      parseExpectedLockVersion(req),
    ),
  });
}));

router.put('/:id/assets', authorize('risks', 'update'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.replaceAssets(
      req.params.id,
      req.body.assets,
      req.user!,
      parseExpectedLockVersion(req),
    ),
  });
}));

router.post('/:id/confirm', authorize('risks', 'confirm'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.confirm(req.params.id, req.user!, parseExpectedLockVersion(req)),
  });
}));

router.post('/:id/close', authorize('risks', 'close'), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await riskDomainService.close(
      req.params.id,
      req.body.comment,
      req.user!,
      parseExpectedLockVersion(req),
    ),
  });
}));

router.post('/:riskId/actions/:actionId/verify', authorizeAny(
  ['risks', 'verify'],
  ['remediation_actions', 'verify'],
), asyncHandler(async (req: Request, res: Response) => {
  res.json({
    success: true,
    data: await remediationService.verify(
      req.params.riskId,
      req.params.actionId,
      req.body,
      req.user!,
      parseExpectedLockVersion(req),
    ),
  });
}));

router.delete('/:id', authorize('risks', 'update'), asyncHandler(async (req: Request, res: Response) => {
  await riskDomainService.remove(req.params.id, req.user!);
  res.status(204).send();
}));

export default router;
