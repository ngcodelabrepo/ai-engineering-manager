import { Global, Module, type DynamicModule } from "@nestjs/common";
import { DB, type Db } from "./db/client.js";
import type { JwtVerifier } from "./identity/jwt.js";
import { JWT_VERIFIER } from "./identity/tokens.js";

export interface CoreDeps {
  db: Db;
  verifier: JwtVerifier;
}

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
      ],
      exports: [DB, JWT_VERIFIER],
    };
  }
}
