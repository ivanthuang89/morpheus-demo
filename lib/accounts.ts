export interface KeyDates {
  period1: string;
  period2: string;
  period3: string;
  endDate: string;
}

export const AD_ACCOUNTS: {
  id: string;
  name: string;
  sheetId?: string;
  partnershipsSheetId?: string;
  keyDates: KeyDates;
}[] = [
  {
    id: 'act_1172084167273843',
    name: 'Miso Robotics',
    sheetId: '16ODUD7ZuXzVjZW4cFGBbNZVnuxUs-lTtYEz-0mNd_nM',
    partnershipsSheetId: '1lDCmBRzPCHq-6bdadSkni80La25FjfHkk9wGaKEDZOc',
    keyDates: { period1: '', period2: '', period3: '', endDate: '2026-05-15' },
  },
  {
    id: 'act_2114746535710935',
    name: 'Green Coffee Company',
    sheetId: '1SwEW_-oTaIDyr-FImyTE5XBxsjg3Ywj1Kv7H-rXolY8',
    partnershipsSheetId: '1lIikkfRfZZ6RKtQznqqUsbcpwAzW58d7UbTpk-CR6bQ',
    keyDates: { period1: '', period2: '', period3: '', endDate: '2026-03-31' },
  },
  {
    id: 'act_756036956560992',
    name: 'EnergyX',
    sheetId: '1EDKQVtQBCUTbinsQ9eS6P5n_jnI3aimphjcAN-csTDo',
    partnershipsSheetId: '1KZoXmq_jdgNL3zD42vkIrw10Dng4Y1aRpAySECPoSQI',
    keyDates: { period1: '2026-04-16', period2: '', period3: '', endDate: '2026-06-04' },
  },
  {
    id: 'act_393192675845828',
    name: 'Frontieras',
    sheetId: '1SH3jK22vq-bUyt8fgGkh4GsrVDqb5biIauazqhSx0Bc',
    partnershipsSheetId: '1QFMMWOBLC72SNkXFFmHhS_NLmZgdCWtBJJDzUdndUKE',
    keyDates: { period1: '2026-04-09', period2: '2026-06-18', period3: '', endDate: '2026-08-13' },
  },
];
