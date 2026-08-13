// Re-export both the value and type for each const-object pattern enum.
// Using inline type/export to avoid duplicate identifier errors with erasableSyntaxOnly.

export {PostStatus as PostStatusValue, type PostStatus} from './PostStatus.ts'
export {ShowStatus as ShowStatusValue, type ShowStatus} from './ShowStatus.ts'
