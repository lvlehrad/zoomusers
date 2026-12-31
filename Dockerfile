FROM ghcr.io/nodebb/nodebb:4.17.4

WORKDIR /usr/src/app

# Install all 15 active plugins pinned to exact verified versions (reproducible builds)
RUN npm install --save-exact --no-audit --no-fund \
    @nodebb/nodebb-plugin-reactions@3.1.11 \
    nodebb-plugin-category-queue@2.0.0 \
    nodebb-plugin-composer-default@11.1.2 \
    nodebb-plugin-customize@5.0.1 \
    nodebb-plugin-dbsearch@7.0.8 \
    nodebb-plugin-emoji@6.0.21 \
    nodebb-plugin-emoji-android@4.3.2 \
    nodebb-plugin-feed@4.0.4 \
    nodebb-plugin-hashtags@4.0.1 \
    nodebb-plugin-markdown@13.3.1 \
    nodebb-plugin-mentions@5.0.5 \
    nodebb-plugin-poll@4.3.3 \
    nodebb-rewards-essentials@1.0.3 \
    nodebb-theme-harmony@3.3.18 \
    nodebb-widget-essentials@8.0.10

# Apply fail-closed zero-IP, behavioral privacy, EXIF stripping, and 72h chat retention patches
COPY --chown=nodebb:nodebb patches/ /usr/src/app/patches/
RUN node /usr/src/app/patches/apply-privacy-patches.js
