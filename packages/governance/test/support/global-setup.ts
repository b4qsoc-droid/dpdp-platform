import {
  loadRootEnv,
  prepareTestDatabase,
  type TestDatabaseUrls,
} from '@dpdp/database/test-support';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrls: TestDatabaseUrls;
  }
}

/** Own throwaway database, so governance tests never touch dev data or other suites. */
export default async function setup(project: TestProject) {
  loadRootEnv();
  const urls = await prepareTestDatabase('dpdp_test_governance');
  project.provide('dbUrls', urls);
}
