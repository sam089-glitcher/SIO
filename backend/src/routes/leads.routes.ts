import { LeadReviewStatus } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { recordAuditLog } from '../services/audit';

export const leadsRouter = Router();

leadsRouter.get('/', authenticate, requirePermission('lead:read'), asyncHandler(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const signals = await prisma.leadSignal.findMany({
    where: {
      organisationId: req.auth!.organisationId,
      ...(status && ['NEW', 'QUALIFIED', 'DISMISSED'].includes(status) ? { status: status as LeadReviewStatus } : {}),
      ...(typeof req.query.intent === 'string' ? { leadIntent: req.query.intent as never } : {}),
    },
    include: {
      comment: true,
      content: { include: { aiAnalysis: { include: { primaryTopic: true } } } },
      campaign: { select: { id: true, name: true } },
    },
    orderBy: [{ status: 'asc' }, { leadScore: 'desc' }, { createdAt: 'desc' }],
    take: Math.min(Math.max(Number(req.query.limit) || 50, 1), 100),
  });
  return res.json({ leads: signals });
}));

const ReviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('QUALIFY') }),
  z.object({ action: z.literal('DISMISS') }),
  z.object({ action: z.literal('LINK_CAMPAIGN'), campaignId: z.string().uuid() }),
]);

leadsRouter.patch('/:id', authenticate, requirePermission('lead:review'), asyncHandler(async (req, res) => {
  const body = ReviewSchema.parse(req.body);
  const orgId = req.auth!.organisationId;
  const leadId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const existing = await prisma.leadSignal.findFirst({ where: { id: leadId, organisationId: orgId } });
  if (!existing) throw new AppError('Lead signal not found.', 404, 'NOT_FOUND');

  let lead;
  if (body.action === 'LINK_CAMPAIGN') {
    if (existing.status !== 'QUALIFIED') throw new AppError('Qualify this signal before linking it to a campaign.', 409, 'LEAD_NOT_QUALIFIED');
    const campaign = await prisma.campaign.findFirst({ where: { id: body.campaignId, organisationId: orgId, deletedAt: null }, select: { id: true } });
    if (!campaign) throw new AppError('Campaign not found.', 404, 'NOT_FOUND');
    lead = await prisma.leadSignal.update({ where: { id: existing.id }, data: { campaignId: campaign.id } });
  } else {
    const status: LeadReviewStatus = body.action === 'QUALIFY' ? 'QUALIFIED' : 'DISMISSED';
    lead = await prisma.leadSignal.update({ where: { id: existing.id }, data: { status, reviewedById: req.auth!.userId, reviewedAt: new Date() } });
  }

  await recordAuditLog({ organisationId: orgId, userId: req.auth!.userId, action: `LEAD_${body.action}`, resourceType: 'LeadSignal', resourceId: existing.id, details: body.action === 'LINK_CAMPAIGN' ? { campaignId: body.campaignId } : {}, ip: req.ip });
  return res.json({ lead });
}));
