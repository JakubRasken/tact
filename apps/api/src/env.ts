export interface AuthEnv {
  OWNER_EMAIL?: string;
  OWNER_PASSWORD_HASH?: string;
  APP_ENV?: string;
  DEV_USER_EMAIL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}

export interface Env extends AuthEnv {
  HELICON_TOKEN?: string;
  HELICON_OWNER_EMAIL?: string;
  DB: D1Database;
  ATTACHMENTS: R2Bucket;
}

export interface Variables {
  email: string;
}

export type AppEnv = { Bindings: Env; Variables: Variables };
