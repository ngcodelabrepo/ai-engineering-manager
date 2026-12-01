import { Global, Module, type DynamicModule } from "@nestjs/common";
import { DB, type Db } from "./db/client.js";
import type { JwtVerifier } from "./identity/jwt.js";
import { JWT_VERIFIER } from "./identity/tokens.js";
import { STORAGE, type Storage } from "./storage/storage.js";

export interface CoreDeps {
  db: Db;
  verifier: JwtVerifier;
  /** Object storage; routes that need it fail with an error when it is not configured. */
  storage?: Storage;
}

const notConfigured = () => Promise.reject(new Error("object storage is not configured"));
const unconfiguredStorage: Storage = {
  presignPut: notConfigured,
  head: notConfigured,
  delete: notConfigured,
};

/** Process-wide dependencies, built in main.ts (or by tests) and shared with every module. */
@Global()
@Module({})
export class CoreModule {
  static forRoot(deps: CoreDeps): DynamicModule {
    return {
      module: CoreModule,
      providers: [
        { provide: DB, useValue: deps.db },
        { provide: JWT_VERIFIER, useValue: deps.verifier },
        { provide: STORAGE, useValue: deps.storage ?? unconfiguredStorage },
      ],
      exports: [DB, JWT_VERIFIER, STORAGE],
    };
  }
}
