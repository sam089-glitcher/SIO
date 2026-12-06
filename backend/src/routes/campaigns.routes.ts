import { CampaignStatus } from '@prisma/client';
import { Router } from 'express';
import { CreateCampaignSchema, VoluntaryRegistrationSchema, hashIpAddress } from '@sio/shared';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate, requirePermission } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { sanitizeDeep } from '../middleware/sanitize';
import { recordAuditLog } from '../services/audit';

export const campaignsRouter = Router();
export const publicCampaignsRouter = Router();

campaignsRouter.post(
  '/',
  authenticate,
  requirePermission('campaign:write'),
  asyncHandler(async (req, res) => {
    const body = CreateCampaignSchema.parse(sanitizeDeep(req.body));
    const orgId = req.auth!.organisationId;

    const existingSlug = await prisma.landingPage.findUnique({ where: { slug: body.slug } });
    if (existingSlug) {
      throw new AppError('This landing page slug is already in use.', 409, 'SLUG_EXISTS');
    }

    const campaign = await prisma.campaign.create({
      data: {
        organisationId: orgId,
        createdById: req.auth!.userId,
        name: body.name,
        objective: body.objective,
        targetTopic: body.targetTopic,
        educationalContent: body.educationalContent,
        status: body.isPublished ? 'ACTIVE' : 'DRAFT',
        landingPage: {
          create: {
            slug: body.slug,
            headline: body.headline,
            description: body.description,
            consentText: body.consentText,
            privacyNoticeUrl: body.privacyNoticeUrl || null,
            isPublished: body.isPublished,
          },
        },
      },
      include: { landingPage: true },
    });

    await recordAuditLog({
      organisationId: orgId,
      userId: req.auth!.userId,
      action: 'CAMPAIGN_CREATE',
      resourceType: 'Campaign',
      resourceId: campaign.id,
      details: { name: campaign.name, slug: body.slug },
      ip: req.ip,
    });

    return res.status(201).json({ campaign });
  })
);

campaignsRouter.get(
  '/',
  authenticate,
  requirePermission('campaign:read'),
  asyncHandler(async (req, res) => {
    const campaigns = await prisma.campaign.findMany({
      where: { organisationId: req.auth!.organisationId, deletedAt: null },
      include: {
        landingPage: true,
        _count: {
          select: {
            consentRecords: {
              where: { withdrawnAt: null, erasedAt: null },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.json({ campaigns });
  })
);

campaignsRouter.get(
  '/:id',
  authenticate,
  requirePermission('campaign:read'),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
      include: {
        landingPage: true,
        consentRecords: {
          where: { erasedAt: null },
          select: {
            id: true,
            displayName: true,
            contactEmail: true,
            consentGiven: true,
            consentVersion: true,
            purposeAgreed: true,
            preferredTopics: true,
            withdrawnAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });
    if (!campaign) {
      throw new AppError('Campaign not found.', 404, 'NOT_FOUND');
    }
    return res.json({ campaign });
  })
);

const UpdateCampaignSchema = z.object({
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED']).optional(),
  isPublished: z.boolean().optional(),
  educationalContent: z.string().min(10).max(20000).optional(),
});

campaignsRouter.patch(
  '/:id',
  authenticate,
  requirePermission('campaign:write'),
  asyncHandler(async (req, res) => {
    const body = UpdateCampaignSchema.parse(sanitizeDeep(req.body));
    const existing = await prisma.campaign.findFirst({
      where: { id: String(req.params.id), organisationId: req.auth!.organisationId, deletedAt: null },
      include: { landingPage: true },
    });
    if (!existing) throw new AppError('Campaign not found.', 404, 'NOT_FOUND');

    const updated = await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        status: body.status as CampaignStatus | undefined,
        educationalContent: body.educationalContent,
        landingPage:
          body.isPublished !== undefined && existing.landingPage
            ? { update: { isPublished: body.isPublished } }
            : undefined,
      },
      include: { landingPage: true },
    });

    await recordAuditLog({
      organisationId: req.auth!.organisationId,
      userId: req.auth!.userId,
      action: 'CAMPAIGN_UPDATE',
      resourceType: 'Campaign',
      resourceId: existing.id,
      ip: req.ip,
    });

    return res.json({ campaign: updated });
  })
);

// Public Voluntary Campaign Landing Page Endpoints (No unsolicited outreach!)
publicCampaignsRouter.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const page = await prisma.landingPage.findUnique({
      where: { slug: String(req.params.slug) },
      include: {
        campaign: {
          select: {
            id: true,
            name: true,
            objective: true,
            targetTopic: true,
            educationalContent: true,
            status: true,
            organisation: { select: { name: true } },
          },
        },
      },
    });

    if (!page || !page.isPublished || page.campaign.status !== 'ACTIVE') {
      throw new AppError('Published awareness campaign page not found.', 404, 'NOT_FOUND');
    }

    await prisma.landingPage.update({
      where: { id: page.id },
      data: { visitCount: { increment: 1 } },
    });

    return res.json({
      landingPage: {
        slug: page.slug,
        headline: page.headline,
        description: page.description,
        consentText: page.consentText,
        privacyNoticeUrl: page.privacyNoticeUrl,
        visitCount: page.visitCount + 1,
        campaign: page.campaign,
      },
    });
  })
);

publicCampaignsRouter.post(
  '/:slug/register',
  asyncHandler(async (req, res) => {
    const body = VoluntaryRegistrationSchema.parse(sanitizeDeep(req.body));
    const page = await prisma.landingPage.findUnique({
      where: { slug: String(req.params.slug) },
      include: { campaign: true },
    });

    if (!page || !page.isPublished || page.campaign.status !== 'ACTIVE') {
      throw new AppError('Published awareness campaign page not found.', 404, 'NOT_FOUND');
    }

    const record = await prisma.consentRecord.create({
      data: {
        organisationId: page.campaign.organisationId,
        campaignId: page.campaign.id,
        landingPageId: page.id,
        displayName: body.displayName,
        contactEmail: body.contactEmail.toLowerCase(),
        consentGiven: true,
        consentVersion: body.consentVersion,
        purposeAgreed: body.purposeAgreed,
        preferredTopics: body.preferredTopics,
        ipHash: req.ip ? hashIpAddress(req.ip) : null,
      },
      select: {
        id: true,
        consentGiven: true,
        consentVersion: true,
        purposeAgreed: true,
        createdAt: true,
      },
    });

    await recordAuditLog({
      organisationId: page.campaign.organisationId,
      action: 'CONSENT_VOLUNTARY_REGISTER',
      resourceType: 'ConsentRecord',
      resourceId: record.id,
      details: { campaignId: page.campaign.id },
      ip: req.ip,
    });

    return res.status(201).json({
      registered: true,
      consentRecord: record,
      message: 'Thank you for voluntarily registering with explicit consent.',
    });
  })
);
