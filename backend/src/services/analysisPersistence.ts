import { persistAIAnalysisRecords } from '@sio/shared';
import { prisma } from '../db/prisma';
import { AIAnalyzeResponseItem } from './aiClient';

export async function persistAIAnalysisBatch(
  organisationId: string,
  results: AIAnalyzeResponseItem[],
  duplicatePairs: Array<{ contentId: string; duplicateOfId: string; similarity: number }> = []
) {
  return persistAIAnalysisRecords(prisma, organisationId, results, duplicatePairs);
}
