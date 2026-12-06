import { z } from 'zod';

export const SocialPlatformSchema = z.enum(['INSTAGRAM', 'REDDIT', 'LINKEDIN', 'X']);

export const RegisterSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(120),
  organisationName: z.string().min(2).max(120),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const CreateTaskSchema = z.object({
  name: z.string().min(2).max(120),
  niche: z.string().min(2).max(160),
  keywords: z.array(z.string().min(1).max(80)).min(1).max(30),
  hashtags: z.array(z.string().min(1).max(80)).max(30).default([]),
  topics: z.array(z.string().min(1).max(80)).max(20).default([]),
  platforms: z.array(SocialPlatformSchema).min(1),
  frequencyMinutes: z.number().int().min(5).max(10080).default(60),
  dateFrom: z.string().datetime().optional().nullable(),
  dateTo: z.string().datetime().optional().nullable(),
  retentionDays: z.number().int().min(7).max(730).default(90),
  searchConfig: z.record(z.unknown()).optional(),
  isActive: z.boolean().default(true),
});

export const UpdateTaskSchema = CreateTaskSchema.partial();

export const BrowserConnectSchema = z.object({
  accountLabel: z.string().min(1).max(120).optional(),
});

export const ReviewActionSchema = z.object({
  notes: z.string().max(2000).optional(),
  assignedToId: z.string().uuid().optional().nullable(),
  educationalSuggestion: z.string().max(4000).optional(),
  escalateSafety: z.boolean().optional(),
});

export const CreateCampaignSchema = z.object({
  name: z.string().min(2).max(160),
  objective: z.string().min(5).max(1000),
  targetTopic: z.string().min(2).max(160),
  educationalContent: z.string().min(10).max(20000),
  slug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/),
  headline: z.string().min(3).max(200),
  description: z.string().min(10).max(4000),
  consentText: z.string().min(10).max(2000),
  privacyNoticeUrl: z.string().url().optional().nullable(),
  isPublished: z.boolean().default(false),
});

export const VoluntaryRegistrationSchema = z.object({
  displayName: z.string().min(1).max(120).optional(),
  contactEmail: z.string().email().max(255),
  consentGiven: z.literal(true, {
    errorMap: () => ({ message: 'Explicit consent is required to register.' }),
  }),
  consentVersion: z.string().min(1).max(40).default('1.0'),
  purposeAgreed: z.string().min(5).max(500),
  preferredTopics: z.array(z.string().max(80)).max(10).default([]),
});

export const UpdateOrgSettingsSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  defaultNiche: z.string().max(160).optional(),
  retentionDays: z.number().int().min(7).max(730).optional(),
  requireHumanApproval: z.boolean().optional(),
  aggregateSensitiveOnly: z.boolean().optional(),
  aiProvider: z.enum(['openai', 'huggingface', 'local_llm', 'local_nlp']).optional(),
  aiModel: z.string().max(160).optional(),
  aiEndpoint: z.string().max(300).optional().nullable(),
  aiApiKey: z.string().max(400).optional(),
});
