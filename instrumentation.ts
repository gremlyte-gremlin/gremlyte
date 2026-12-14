export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { setupRequired } = await import('./lib/users');
    setupRequired();

    // Preserve startup validation of the operator's connector config.
    (await import('./lib/connectors/hub')).getHub();
  }
}
