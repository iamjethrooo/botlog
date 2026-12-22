import Head from 'next/head';
import Link from 'next/link';
import CommunityActivities from '../components/CommunityActivities/CommunityActivities';
import AccountMenu from '../components/AccountMenu/AccountMenu';
import { requirePageSession } from '../shared/get-server-session';

export default function CommunityPage() {
  return <main className="site-width py-6"><Head><title>Community | Botlog</title></Head>
    <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="page-title">Community</h1><AccountMenu /></header>
    <Link className="button mt-4" href="/member">My account</Link>
    <CommunityActivities />
  </main>;
}
export const getServerSideProps = requirePageSession;
