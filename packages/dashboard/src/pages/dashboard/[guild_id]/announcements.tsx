import { useRouter } from "next/router";
import type { ReactElement } from "react";
import DashboardLayout from "../../../components/DashboardLayout";
import ScheduleManager from "../../../components/ScheduleManager/ScheduleManager";
import { requirePageSession } from "../../../shared/get-server-session";
import type { NextPageWithLayout } from "../../_app";
const Announcements: NextPageWithLayout = () => {
  const { query } = useRouter();
  const guildId = typeof query.guild_id === "string" ? query.guild_id : "";
  return (
    <section>
      <h1 className="page-title">Announcements</h1>
      {guildId ? <ScheduleManager key={guildId} guildId={guildId} /> : null}
    </section>
  );
};
Announcements.getLayout = (page: ReactElement) => (
  <DashboardLayout>{page}</DashboardLayout>
);
export const getServerSideProps = requirePageSession;
export default Announcements;
