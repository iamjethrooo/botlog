import { dashboardError } from '@bbc-bot/node/userErrors.cjs';
import type { ReactNode } from 'react';
import Logo from '../Logo/Logo';
import Link from 'next/link';
import { trpc } from '../../utils/trpc';
import { useRouter } from 'next/router';
import Head from 'next/head';
import AccountMenu from '../AccountMenu/AccountMenu';
import { useConfirmNavigation } from '../UnsavedChanges/UnsavedChanges';
import RuntimeHealth from '../RuntimeHealth/RuntimeHealth';

const navigationGroups = [
  {
    label: 'Features',
    sections: [
      { path: '/commands', label: 'Commands' },
      { path: '/temporary_channels', label: 'Temporary Voice' },
      { path: '/welcome_messages', label: 'Welcome Messages' },
      { path: '/giveaways', label: 'Giveaways' },
      { path: '/announcements', label: 'Announcements' },
      { path: '/community', label: 'Events and quests' }
    ]
  },
  {
    label: 'Economy',
    sections: [
      { path: '/economy', label: 'Economy' },
      { path: '/shop', label: 'Shop' },
      { path: '/recovery', label: 'Coin recovery' }
    ]
  },
  {
    label: 'Administration',
    sections: [
      { path: '/setup', label: 'Setup checklist' },
      { path: '/operations', label: 'Service monitoring' },
      { path: '/configuration', label: 'Channel rules and staff access' }
    ]
  }
];

const DashboardLayout = ({ children }: { children: ReactNode }) => {
  const router = useRouter();
  const confirmNavigation = useConfirmNavigation();
  const guildId = typeof router.query.guild_id === 'string' ? router.query.guild_id : '';
  const { data, error, isFetching, isLoading, refetch } = trpc.guild.getAll.useQuery();
  const guild = data?.apiGuilds.find(server => server.id === guildId);
  const hasSettings = data?.dbGuilds.some(server => server.id === guildId);
  const isOverview = router.pathname === '/dashboard/[guild_id]';

  function isSectionActive(path: string) {
    const sectionRoute = `/dashboard/[guild_id]${path}`;
    return router.pathname === sectionRoute || router.pathname.startsWith(`${sectionRoute}/`);
  }

  return (
    <>
      <Head><title>Server settings | BBC Bot</title></Head>
      <header className="site-header">
        <div className="site-width flex flex-wrap items-center justify-between gap-3 py-4">
          <Logo />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Link legacyBehavior href="/dashboard"><a className="button"><span aria-hidden="true">←</span> All servers</a></Link>
            <AccountMenu />
          </div>
        </div>
      </header>
      {guild && !error ? <div className="border-b border-white/10">
        <div className="site-width flex flex-wrap items-center justify-between gap-3 py-4">
          <div className="min-w-0"><p className="break-words font-semibold">{guild.name}</p><p className="muted text-xs">{guild.owner ? 'Owner' : 'Administrator'}</p></div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <label className="min-w-0 text-sm text-slate-300">
              <span className="sr-only">Switch server</span>
              <select
                className="field w-full max-w-[16rem]"
                value={guild?.id ?? ''}
                onChange={event => {
                  if (event.target.value && confirmNavigation()) void router.push(`/dashboard/${event.target.value}`);
                }}
              >
                {!guild ? <option value="" disabled>Choose a server</option> : null}
                {data?.apiGuilds.map(server => <option key={server.id} value={server.id}>{server.name}</option>)}
              </select>
            </label>
            {hasSettings ? <RuntimeHealth guildId={guildId} compact /> : <span className="muted text-xs">Server setup pending</span>}
          </div>
        </div>
      </div> : null}
      <div className="site-width grid gap-6 py-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8">
        <aside className="surface self-start p-4">
          <p className="eyebrow">Server settings</p>
          {guild && !error && hasSettings ? (
            <nav aria-label="Server settings" className="mt-4 grid grid-cols-2 items-start gap-2 border-t border-white/10 pt-3 lg:block lg:space-y-2">
              <Link legacyBehavior href={`/dashboard/${guildId}`}>
                <a aria-current={isOverview ? 'page' : undefined} className={`block rounded-lg px-3 py-2 text-sm font-medium ${isOverview ? 'bg-indigo-300/15 text-indigo-200' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
                  Overview
                </a>
              </Link>
              {navigationGroups.map(group => {
                const activeGroup = group.sections.some(section => isSectionActive(section.path));
                return (
                  <details key={`${guildId}:${router.pathname}:${group.label}`} open={activeGroup}>
                    <summary className={`cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold hover:bg-white/5 ${activeGroup ? 'text-indigo-200' : 'text-slate-300 hover:text-white'}`}>
                      {group.label}
                    </summary>
                    <ul className="ml-3 mt-1 space-y-1 border-l border-white/10 pl-2">
                      {group.sections.map(section => {
                        const active = isSectionActive(section.path);
                        return (
                          <li key={section.path}>
                            <Link legacyBehavior href={`/dashboard/${guildId}${section.path}`}>
                              <a aria-current={active ? 'page' : undefined} className={`block rounded-lg px-3 py-2 text-sm font-medium ${active ? 'bg-indigo-300/15 text-indigo-200' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`}>
                                {section.label}
                              </a>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                );
              })}
            </nav>
          ) : null}
        </aside>
        <main className="min-w-0">
          {isLoading ? <p className="status-panel" role="status">Checking server access…</p> : error ? (
            <div className="status-panel">
              <p role="alert">{dashboardError(error, "Dashboard Layout", false)}</p>
              <button className="button mt-3" type="button" disabled={isFetching} onClick={() => void refetch()}>Try again</button>
            </div>
          ) : !guild ? (
            <p className="status-panel" role="status">This server is no longer in your manageable server list. <Link legacyBehavior href="/dashboard"><a className="text-indigo-200 underline">View your servers</a></Link></p>
          ) : !hasSettings && !isOverview ? (
            <p className="status-panel" role="status">BBC Bot has joined, and server settings are still being set up. <Link legacyBehavior href={`/dashboard/${guildId}`}><a className="text-indigo-200 underline">View setup status</a></Link></p>
          ) : children}
        </main>
      </div>
    </>
  );
};

export default DashboardLayout;
