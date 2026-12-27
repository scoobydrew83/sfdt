let contentRoot: ParentNode | null = null;

/** Set (or clear, with null) the shared mount for injected content-script UI. */
export function setContentRoot(root: ParentNode | null): void {
  contentRoot = root;
}

/** The shared injected-UI mount, or null when running on a light-DOM surface. */
export function getContentRoot(): ParentNode | null {
  return contentRoot;
}
