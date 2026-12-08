import type { Request, Response } from 'express';
import { enforceBusinessAccess } from '../../middleware/auth.js';

export function getTenantWhereClause(
  req: Request,
  res: Response,
  columnName = 'business_id'
): { ok: boolean; sql: string; params: string[] } {
  const requestedBiz = (req.query.businessId as string | undefined)?.trim();
  const access = enforceBusinessAccess(req, res, requestedBiz);
  if (!access.allowed) {
    return { ok: false, sql: '', params: [] };
  }
  if (access.scopedBusinessId) {
    return { ok: true, sql: `${columnName} = ?`, params: [access.scopedBusinessId] };
  }
  if (req.authUser!.isSuperAdmin) {
    return { ok: true, sql: '1 = 1', params: [] };
  }
  const placeholders = req.authUser!.businessIds.map(() => '?').join(',');
  return {
    ok: true,
    sql: `${columnName} IN (${placeholders})`,
    params: req.authUser!.businessIds,
  };
}
