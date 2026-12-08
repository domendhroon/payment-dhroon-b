import { CheckoutPayload } from '../checkout/HostedCheckoutPage';

export interface DemoProduct {
  id: string;
  name: string;
  edition: string;
  priceMinor: number;
}

export const DEMO_PRODUCTS: DemoProduct[] = [
  {
    id: 'pos-pro',
    name: 'Dhroon POS Pro License',
    edition: '1-Year Single Branch · Instant Key',
    priceMinor: 150000,
  },
  {
    id: 'ecom-starter',
    name: 'Storefront Starter Theme',
    edition: 'Lifetime Updates · Full Source',
    priceMinor: 85000,
  },
  {
    id: 'cloud-bundle',
    name: 'Enterprise Multi-Branch Pack',
    edition: '5 Devices + Priority Support',
    priceMinor: 249000,
  },
];

export function buildSampleCheckoutPayload(product: DemoProduct, orderCode: string): CheckoutPayload {
  const now = Date.now();
  return {
    invoice: {
      invoiceRef: `INV-DEMO-${orderCode}`,
      businessRef: orderCode,
      businessName: 'Dhroon Digital Store',
      expectedAmountMinor: product.priceMinor,
      currency: 'BDT',
      paymentChannel: 'MFS_TRANSFER',
      status: 'UNPAID',
      paymentStatus: 'PENDING_VERIFICATION',
      lockedProviderCode: null,
      lockedProviderName: null,
      lockedReceivingAccountId: null,
      paidAt: null,
      expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
      createdAt: new Date(now).toISOString(),
      settledTxId: null,
    },
    paymentOptions: [
      {
        providerCode: 'BKASH',
        providerName: 'bKash',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-bkash-personal',
            accountNumber: '01711-000111',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-bkash-merchant',
            accountNumber: '01711-222333',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'MERCHANT',
          },
          {
            id: 'demo-bkash-agent',
            accountNumber: '01711-444555',
            accountHolderName: 'Dhroon Counter',
            accountType: 'AGENT',
          },
        ],
      },
      {
        providerCode: 'NAGAD',
        providerName: 'Nagad',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-nagad-personal',
            accountNumber: '01811-000222',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-nagad-merchant',
            accountNumber: '01811-333444',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'MERCHANT',
          },
        ],
      },
      {
        providerCode: 'ROCKET',
        providerName: 'Rocket',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-rocket-personal',
            accountNumber: '01911-000333',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-rocket-agent',
            accountNumber: '01911-555666',
            accountHolderName: 'Dhroon Counter',
            accountType: 'AGENT',
          },
        ],
      },
      {
        providerCode: 'UPAY',
        providerName: 'Upay',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-upay-personal',
            accountNumber: '01611-000444',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
        ],
      },
      {
        providerCode: 'BANK_TRANSFER',
        providerName: 'Bank Transfer',
        providerType: 'BANK',
        accounts: [
          {
            id: 'demo-bank-1',
            accountNumber: '1501204892001 (BRAC Bank · Gulshan)',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'BANK_ACCOUNT',
          },
        ],
      },
    ],
    lastAttempt: null,
  };
}
