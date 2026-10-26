/**
 * Build script to organize TypeScript definitions for shared components
 * This script runs after the main Directus extension build to set up .d.ts files
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';

const execAsync = promisify(exec);

// The shared entry reports the package version, so it cannot go stale
const { version: PACKAGE_VERSION } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

async function buildTypeDefinitions() {
  console.log('🔧 Setting up TypeScript definitions for shared components...');
  
  try {
    console.log('📦 Organizing type definitions...');
    
    // Ensure dist/shared directory exists
    if (!fs.existsSync('dist/shared')) {
      fs.mkdirSync('dist/shared', { recursive: true });
    }
    
    // Copy manual TypeScript definitions
    if (fs.existsSync('src/shared/types.d.ts')) {
      await execAsync('cp src/shared/types.d.ts dist/shared/index.d.ts');
      console.log('✅ Copied shared type definitions to dist/shared/index.d.ts');
    }
    
    // Create proper shared module exports. Re-exporting the main bundle wholesale keeps
    // this entry identical to the public API in src/exports.ts, so it cannot advertise
    // a name the bundle does not export.
    const sharedExportContent = `
/**
 * Shared ItemSelector API for other extensions
 * 
 * @example
 * import { useItemSelector, ItemSelectorDrawer } from 'directus-extension-expandable-blocks/shared';
 */

export * from '../index.js';

// Export version info
export const SHARED_VERSION = '${PACKAGE_VERSION}';
`;

    fs.writeFileSync('dist/shared/index.js', sharedExportContent.trim());
    console.log('✅ Created shared module export at dist/shared/index.js');
    
    console.log('✅ TypeScript definitions set up successfully!');
    console.log('📁 Shared components available at: dist/shared/');
    console.log('🔗 Import with: import { useItemSelector } from "directus-extension-expandable-blocks/shared"');
    
  } catch (error) {
    console.error('❌ Error setting up type definitions:', error);
    process.exit(1);
  }
}

buildTypeDefinitions();