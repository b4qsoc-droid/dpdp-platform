import type { TestProject } from 'vitest/node';
import { loadRootEnv, prepareTestDatabase, type TestDatabaseUrls } from '../test-support/index.js';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrls: TestDatabaseUrls;
  }
}

export default async function setup(project: TestProject) {
  loadRootEnv();
  const urls = await prepareTestDatabase('dpdp_test_database');
  project.provide('dbUrls', urls);
}
