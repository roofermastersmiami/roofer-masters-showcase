import { createFileRoute, Outlet, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  myMembershipsQuery,
  myRolesQuery,
  RolesContext,
} from "@/components/dashboard/RolesContext";
import { CrmShell } from "@/components/dashboard/CrmShell";
import { CompanySetupForm } from "@/components/dashboard/Onboarding";
import { pageMeta } from "@/lib/seo";
export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      ...pageMeta(
        "Workspace | Roofer Masters CRM",
        "Private customer, roofing production and financial workspace.",
      ),
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: Dashboard,
});
function Dashboard() {
  const { user } = Route.useRouteContext();
  const owner = useQuery(myRolesQuery(user.id));
  const memberships = useQuery(myMembershipsQuery(user.id));
  const qc = useQueryClient();
  const navigate = useNavigate();
  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/auth", replace: true });
  }
  if (owner.isPending || memberships.isPending)
    return <p className="py-20 text-center text-muted-foreground">Loading your workspace…</p>;
  if (owner.error || memberships.error)
    return (
      <p role="alert" className="p-8 text-destructive">
        Team access could not be verified. Refresh to try again.
      </p>
    );
  if (!owner.data.length && !(memberships.data ?? []).length)
    // Self-serve signup: a signed-in account with no role and no company
    // workspace creates its company here (migration 0100's RPC). The new
    // company is a fully isolated tenant from its first row.
    return (
      <div className="mx-auto max-w-lg p-8">
        <h1 className="text-center text-2xl font-bold">Create your company workspace</h1>
        <p className="mb-6 mt-3 text-center text-muted-foreground">
          Tell us about your roofing company and your CRM is ready — leads, measurements, proposals
          and permits, all in one place.
        </p>
        <CompanySetupForm
          onCreated={() => {
            void qc.invalidateQueries({ queryKey: ["my-roles", user.id] });
            void qc.invalidateQueries({ queryKey: ["my-memberships", user.id] });
          }}
        />
        <div className="mt-6 text-center">
          <Button variant="outline" onClick={() => void signOut()}>
            Sign in with another account
          </Button>
        </div>
      </div>
    );
  if (!owner.data.length)
    return (
      <div className="mx-auto max-w-lg p-8 text-center">
        <h1 className="text-2xl font-bold">No CRM access yet</h1>
        <p className="mt-3 text-muted-foreground">
          Ask your company owner to give your account a team role in Team &amp; access.
        </p>
        <Button className="mt-6" variant="outline" onClick={() => void signOut()}>
          Sign in with another account
        </Button>
      </div>
    );
  return (
    <RolesContext.Provider value={owner.data}>
      <CrmShell email={user.email ?? ""} onSignOut={() => void signOut()}>
        <Outlet />
      </CrmShell>
    </RolesContext.Provider>
  );
}
