import { createContext, useContext } from "react";
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
export const myRolesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["my-roles", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", userId);
      if (error) throw error;
      return (data ?? []).map((r) => r.role as string);
    },
  });
export const myMembershipsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["my-memberships", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("crm_company_memberships")
        .select("company_id, user_id, role")
        .eq("user_id", userId);
      if (error) throw error;
      return (data ?? []).map((r) => ({
        company_id: r.company_id as string,
        user_id: r.user_id as string,
        role: r.role as string,
      }));
    },
  });
export const RolesContext = createContext<string[]>([]);
export const useRoles = () => useContext(RolesContext);
