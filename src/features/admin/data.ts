import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/shared/api';
import type { ActionName, ActionPayload } from '@/shared/contracts';

export function useAction<A extends ActionName>(
  name: A,
  payload: ActionPayload<A>,
  enabled = true,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [name, payload],
    enabled,
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
    queryFn: async () => {
      const result = await api.invoke(name, payload);
      if (!result.ok) throw new Error(result.error.code);
      return result.data;
    },
  });
}
export function useWrite<A extends ActionName>(action: A) {
  const api = useApiClient();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (payload: ActionPayload<A>) => {
      const response = await api.invoke(action, payload);
      if (!response.ok) throw new Error(response.error.code);
      return response.data;
    },
    onSettled: () => cache.invalidateQueries(),
  });
}
