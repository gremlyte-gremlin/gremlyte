export interface ServiceStatus { id: string; name: string; ok: boolean; ms: number }

export function serviceIndex(services: readonly ServiceStatus[], id?: string) {
  return services.findIndex(service => service.id === id);
}
