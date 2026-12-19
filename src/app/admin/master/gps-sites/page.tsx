import { redirect } from "next/navigation";

/** The old GPS sites list (one client per geofence) is now part of "Sites and clients". */
export default function GpsSitesPage() {
  redirect("/admin/master/sites?tab=sites");
}
