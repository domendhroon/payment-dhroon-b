import { Router } from 'express';
import { requireUserAuth } from '../middleware/auth.js';
import { accountsRoutes } from './admin/accountsRoutes.js';
import { devicesRoutes } from './admin/devicesRoutes.js';
import { integrationsAndSecurityRoutes } from './admin/integrationsAndSecurityRoutes.js';
import { invoicesRoutes } from './admin/invoicesRoutes.js';
import { overviewRoutes } from './admin/overviewRoutes.js';
import { transactionsAndReviewRoutes } from './admin/transactionsAndReviewRoutes.js';

export const adminRoutes = Router();
adminRoutes.use(requireUserAuth);

adminRoutes.use(overviewRoutes);
adminRoutes.use(accountsRoutes);
adminRoutes.use(devicesRoutes);
adminRoutes.use(invoicesRoutes);
adminRoutes.use(transactionsAndReviewRoutes);
adminRoutes.use(integrationsAndSecurityRoutes);
