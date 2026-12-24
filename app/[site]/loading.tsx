import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { ui } from "@/components/app/ui";
import { PageComing } from "@/components/app/use-coming.ts";
export default function Loading() {
  return <div className={ui.page} aria-busy="true"><PageComing /><Skeleton label="Loading the report" lines={2} /><div className={ui.card} style={{ minHeight: 320 }}><Skeleton label="Loading the chart" lines={6} /></div><div className={ui.columns}><div className={ui.card}><Skeleton lines={5} /></div><div className={ui.card}><Skeleton lines={5} /></div></div></div>;
}
