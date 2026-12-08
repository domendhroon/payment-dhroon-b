import React from 'react';
import { humanizeStatus } from '../../lib/dashboardTypes';

export function StatusLabel({ status }: { status: string }) {
  const color =
    status === 'PAID' ||
    status === 'SUCCESSFUL' ||
    status === 'ONLINE' ||
    status === 'SYNCED' ||
    status === 'PARSED' ||
    status === 'ACTIVE' ||
    status === 'AUTO_VERIFIED' ||
    status === 'MANUAL_VERIFIED' ||
    status === 'DELIVERED' ||
    status === 'RESOLVED' ||
    status === 'VERIFIED' ||
    status === 'INCOMING'
      ? 'text-emerald-700'
      : status === 'MANUAL_VERIFICATION_PENDING' ||
        status === 'PENDING_APPROVAL' ||
        status === 'PENDING_VERIFICATION' ||
        status === 'REVIEW_REQUIRED' ||
        status === 'OVERPAID' ||
        status === 'AUTO_VERIFICATION_PENDING' ||
        status === 'UNVERIFIED' ||
        status === 'UNPARSED' ||
        status === 'OPEN' ||
        status === 'MEDIUM'
      ? 'text-amber-700'
      : status === 'REJECTED' ||
        status === 'DUPLICATE' ||
        status === 'OFFLINE' ||
        status === 'FAILED' ||
        status === 'REVOKED' ||
        status === 'DISABLED' ||
        status === 'EXPIRED' ||
        status === 'CRITICAL' ||
        status === 'HIGH' ||
        status === 'DEAD_LETTER'
      ? 'text-red-700'
      : 'text-slate-600';

  return (
    <span title={status} className={`text-xs font-medium whitespace-nowrap ${color}`}>
      {humanizeStatus(status)}
    </span>
  );
}
