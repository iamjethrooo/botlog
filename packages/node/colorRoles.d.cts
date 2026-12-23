export const colors: readonly { name: string; value: string }[];
export const colorVouchers: Readonly<Record<'Color Role' | 'Color Role S', {
  readonly roleId: string;
  readonly days: number;
}>>;
