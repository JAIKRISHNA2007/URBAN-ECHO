interface AuthLookupResult {
  data: {
    user: {
      id: string;
      is_anonymous?: boolean;
      email_confirmed_at?: string;
    } | null;
  };
  error: { status?: number } | null;
}

export function createUserVerifier(
  getUser: (token: string) => Promise<AuthLookupResult>,
) {
  return async (token: string): Promise<string | null> => {
    const {
      data: { user },
      error,
    } = await getUser(token);
    if (
      error &&
      (!error.status || error.status >= 500 || error.status === 429)
    ) {
      throw error;
    }
    // Supabase also sets this timestamp on automatic confirmation. In demo
    // mode it marks account state and carries no proof of email ownership.
    return error || !user || user.is_anonymous || !user.email_confirmed_at
      ? null
      : user.id;
  };
}
