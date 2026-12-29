import { ForbiddenException, Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict, notFound, SchoolConfigService } from '../school-config/config-support.js';
import { announceRequest } from './notify.js';
import { RequestsService } from './requests.service.js';
import { eligibleApprover, referenceOf, seesAll } from './request-support.js';

/** Deciding a submitted request, level by level. Who may is a matter of permission alone. */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly config: SchoolConfigService,
    private readonly requests: RequestsService,
  ) {}

  approve(context: SchoolContext, id: string, input: { level: number; comment?: string | null }) {
    return this.decide(context, id, 'APPROVED', input);
  }

  reject(context: SchoolContext, id: string, input: { level: number; comment: string }) {
    return this.decide(context, id, 'REJECTED', input);
  }

  private async decide(context: SchoolContext, id: string, decision: 'APPROVED' | 'REJECTED', input: { level: number; comment?: string | null }) {
    const { schoolId, userId } = context;
    const permissions = await this.requests.permissionsOf(context);
    // Someone who may not see a request learns nothing about it by trying to decide it.
    if (!seesAll(permissions)) throw notFound('Request');

    await this.config.write(schoolId, async (tx) => {
      const request = await tx.procurementRequest.findFirst({
        where: { id, schoolId },
        include: { workflowVersion: { include: { levels: { orderBy: { position: 'asc' } } } } },
      });
      if (!request) throw notFound('Request');
      if (request.status !== 'SUBMITTED' || !request.workflowVersion) {
        throw conflict('REQUEST_NOT_AWAITING', 'This request is not waiting for a decision.');
      }
      if (request.requesterUserId === userId) {
        throw new ForbiddenException({ statusCode: 403, code: 'OWN_REQUEST', message: 'Nobody decides their own request.' });
      }
      // The level is named by the caller, so a decision meant for one step cannot land on the next.
      if (request.currentLevel !== input.level) {
        throw conflict('LEVEL_ALREADY_DECIDED', 'This level has already been decided. Reload to see where the request is now.');
      }
      // Asked again here: permission is what it is at the moment of deciding.
      const needed = decision === 'APPROVED' ? 'school.procurement.requests.approve' : 'school.procurement.requests.reject';
      if (!(await eligibleApprover(tx, schoolId, needed, { only: userId }))) throw new ForbiddenException();

      const levels = request.workflowVersion.levels;
      const level = levels.find((l) => l.position === request.currentLevel)!;
      const next = levels.find((l) => l.position === level.position + 1);
      const comment = input.comment ?? null;
      await tx.procurementDecision.create({ data: { schoolId, requestId: id, level: level.position, decision, comment, decidedByUserId: userId } });

      const final = decision === 'REJECTED' || !next;
      const data: Prisma.ProcurementRequestUncheckedUpdateInput = final ? { status: decision, decidedAt: new Date() } : { currentLevel: next.position };
      await tx.procurementRequest.update({ where: { id }, data });

      const about = { id, schoolId, requesterUserId: request.requesterUserId, reference: referenceOf(request.number) };
      await this.config.record(tx, 'PROCUREMENT_REQUEST_DECIDED', schoolId, userId, {
        action: decision === 'APPROVED' ? 'approved' : 'rejected',
        requestId: id, reference: about.reference, workflowVersionId: request.workflowVersion.id, workflowVersion: request.workflowVersion.version,
        level: level.position, levelName: level.name, comment, status: final ? decision : 'SUBMITTED',
      });
      if (decision === 'REJECTED') await announceRequest(tx, 'procurement.rejected', about, userId, level);
      else if (next) {
        await announceRequest(tx, 'procurement.level_approved', about, userId, level);
        await announceRequest(tx, 'procurement.awaiting_approval', about, userId, next);
      } else await announceRequest(tx, 'procurement.approved', about, userId, level);
    });
    return this.requests.view(context, id);
  }
}
