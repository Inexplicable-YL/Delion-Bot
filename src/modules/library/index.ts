import { defineModule } from '../../app/module';
import { implement } from '../../core/protocol/contract';
import { registerPreviewHost } from '../workspace';
import { libraryContract } from './contract';
import { listLibraryItems } from './main/items';
import { libraryPreviewResponse } from './main/preview';

export const libraryModule = defineModule({
  id: 'library',
  register: () => registerPreviewHost('library', libraryPreviewResponse),
  ipc: implement(libraryContract, { items: () => listLibraryItems() }),
});
