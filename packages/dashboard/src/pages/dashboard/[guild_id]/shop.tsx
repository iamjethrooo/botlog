import { type ReactElement } from 'react';
import { useRouter } from 'next/router';
import DashboardLayout from '../../../components/DashboardLayout';
import { requirePageSession } from '../../../shared/get-server-session';
import ShopManager from '../../../components/ShopManager/ShopManager';
import type { NextPageWithLayout } from '../../_app';

const ShopPage: NextPageWithLayout = () => {
  const router = useRouter();
  const guildId = typeof router.query.guild_id === 'string' ? router.query.guild_id : '';
  return guildId ? <ShopManager key={guildId} guildId={guildId} /> : null;
};
ShopPage.getLayout = (page: ReactElement) => <DashboardLayout>{page}</DashboardLayout>;
export const getServerSideProps = requirePageSession;
export default ShopPage;
