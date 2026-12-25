import { searchCatalog } from '../../utils/catalog-search'

export default defineEventHandler(event => searchCatalog(getQuery(event), 'images'))
