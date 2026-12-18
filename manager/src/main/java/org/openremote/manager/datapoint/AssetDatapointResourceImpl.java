/*
 * Copyright 2017, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
package org.openremote.manager.datapoint;

import static org.openremote.model.syslog.SyslogCategory.DATA;
import static org.openremote.model.util.ValueUtil.JSON;

import com.fasterxml.jackson.core.JsonProcessingException;
import io.undertow.servlet.handlers.ServletRequestContext;
import jakarta.ws.rs.BadRequestException;
import jakarta.ws.rs.BeanParam;
import jakarta.ws.rs.NotSupportedException;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.container.AsyncResponse;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import java.io.IOException;
import java.io.InputStream;
import java.io.PipedInputStream;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.apache.commons.io.IOUtils;
import org.openremote.container.timer.TimerService;
import org.openremote.manager.asset.AssetStorageService;
import org.openremote.manager.security.ManagerIdentityService;
import org.openremote.manager.web.ManagerWebResource;
import org.openremote.model.Constants;
import org.openremote.model.asset.Asset;
import org.openremote.model.attribute.Attribute;
import org.openremote.model.attribute.AttributeRef;
import org.openremote.model.datapoint.*;
import org.openremote.model.datapoint.query.AssetDatapointQuery;
import org.openremote.model.http.RequestParams;
import org.openremote.model.security.ClientRole;
import org.openremote.model.syslog.SyslogCategory;
import org.openremote.model.util.UniqueIdentifierGenerator;
import org.openremote.model.value.MetaItemType;

public class AssetDatapointResourceImpl extends ManagerWebResource
    implements AssetDatapointResource {

  private static final Logger DATA_EXPORT_LOG =
      SyslogCategory.getLogger(DATA, AssetDatapointResourceImpl.class);

  protected final AssetStorageService assetStorageService;
  protected final AssetDatapointService assetDatapointService;

  public AssetDatapointResourceImpl(
      TimerService timerService,
      ManagerIdentityService identityService,
      AssetStorageService assetStorageService,
      AssetDatapointService assetDatapointService) {
    super(timerService, identityService);
    this.assetStorageService = assetStorageService;
    this.assetDatapointService = assetDatapointService;
  }

  @Override
  public ValueDatapoint<?>[] getDatapoints(
      @BeanParam RequestParams requestParams,
      String assetId,
      String attributeName,
      AssetDatapointQuery query) {
    try {

      if (isRestrictedUser() && !assetStorageService.isUserAsset(getUserId(), assetId)) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      Asset<?> asset = assetStorageService.find(assetId, true);

      if (asset == null) {
        throw new WebApplicationException(Response.Status.NOT_FOUND);
      }

      // Realm should be accessible
      if (!isRealmActiveAndAccessible(asset.getRealm())) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      // If not logged in, asset should be PUBLIC READ
      if (!isAuthenticated() && !asset.isAccessPublicRead()) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      // If logged in, user should have READ ASSETS role
      if (isAuthenticated()
          && !hasResourceRole(ClientRole.READ_ASSETS.getValue(), Constants.KEYCLOAK_CLIENT_ID)) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      Attribute<?> attribute =
          asset
              .getAttribute(attributeName)
              .orElseThrow(() -> new WebApplicationException(Response.Status.NOT_FOUND));

      checkRestrictedAttributeRead(attribute);

      // If not logged in, attribute should be PUBLIC READ
      if (!isAuthenticated()) {
        attribute
            .getMeta()
            .getValue(MetaItemType.ACCESS_PUBLIC_READ)
            .ifPresentOrElse(
                (v) -> {
                  if (!v) {
                    throw new WebApplicationException(Response.Status.FORBIDDEN);
                  }
                },
                () -> {
                  throw new WebApplicationException(Response.Status.FORBIDDEN);
                });
      }
      if (query != null) {
        return assetDatapointService
            .queryDatapoints(assetId, attribute, query)
            .toArray(ValueDatapoint[]::new);
      }

      return assetDatapointService
          .getDatapoints(new AttributeRef(assetId, attributeName))
          .toArray(ValueDatapoint[]::new);
    } catch (IllegalStateException | IllegalArgumentException ex) {
      throw new BadRequestException(ex);
    } catch (DatapointQueryTooLargeException dqex) {
      throw new WebApplicationException(dqex, Response.Status.REQUEST_ENTITY_TOO_LARGE);
    } catch (UnsupportedOperationException ex) {
      throw new NotSupportedException(ex);
    }
  }

  @Override
  public DatapointPeriod getDatapointPeriod(
      RequestParams requestParams, String assetId, String attributeName) {
    try {
      if (isRestrictedUser() && !assetStorageService.isUserAsset(getUserId(), assetId)) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      Asset<?> asset = assetStorageService.find(assetId, true);

      if (asset == null) {
        throw new WebApplicationException(Response.Status.NOT_FOUND);
      }

      if (!isRealmActiveAndAccessible(asset.getRealm())) {
        throw new WebApplicationException(Response.Status.FORBIDDEN);
      }

      Attribute<?> attribute =
          asset
              .getAttribute(attributeName)
              .orElseThrow(() -> new WebApplicationException(Response.Status.NOT_FOUND));

      checkRestrictedAttributeRead(attribute);

      return assetDatapointService.getDatapointPeriod(assetId, attributeName);
    } catch (IllegalStateException ex) {
      throw new BadRequestException(ex);
    } catch (UnsupportedOperationException ex) {
      throw new NotSupportedException(ex);
    }
  }

  @Override
  public void getDatapointExport(
      AsyncResponse asyncResponse,
      String attributeRefsString,
      long fromTimestamp,
      long toTimestamp,
      DatapointExportFormat format) {
    try {
      if (format == null) {
        throw new WebApplicationException(Response.Status.BAD_REQUEST);
      }

      AttributeRef[] attributeRefs = JSON.readValue(attributeRefsString, AttributeRef[].class);

      if (attributeRefs == null || attributeRefs.length == 0) {
        throw new WebApplicationException(Response.Status.BAD_REQUEST);
      }

      for (AttributeRef attributeRef : attributeRefs) {
        if (isRestrictedUser()
            && !assetStorageService.isUserAsset(getUserId(), attributeRef.getId())) {
          throw new WebApplicationException(Response.Status.FORBIDDEN);
        }

        Asset<?> asset = assetStorageService.find(attributeRef.getId(), true);

        if (asset == null) {
          throw new WebApplicationException(Response.Status.NOT_FOUND);
        }

        if (!isRealmActiveAndAccessible(asset.getRealm())) {
          throw new WebApplicationException(Response.Status.FORBIDDEN);
        }

        Attribute<?> attribute =
            asset
                .getAttribute(attributeRef.getName())
                .orElseThrow(() -> new WebApplicationException(Response.Status.NOT_FOUND));

        checkRestrictedAttributeRead(attribute);
      }

      DATA_EXPORT_LOG.info(
          "User '"
              + getUsername()
              + "' started data export for "
              + attributeRefsString
              + " from "
              + fromTimestamp
              + " to "
              + toTimestamp
              + " in format "
              + format);

      PipedInputStream pipedInputStream =
          assetDatapointService.exportDatapoints(attributeRefs, fromTimestamp, toTimestamp, format);

      // Headers must be set before the body is written
      response.setContentType("application/zip");
      response.setHeader(
          HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"dataexport.zip\"");

      // RESTEasy does not invoke a ConnectionCallback, so a client that goes away is only noticed
      // when a write to it fails; the export timeout ends the export if that never happens.
      // Closing the stream cancels the export in the database.
      try (InputStream fin = pipedInputStream) {
        // Only closed once the export is complete: closing it finishes the ZIP, which would make
        // an incomplete export look complete
        ZipOutputStream zipOut = new ZipOutputStream(response.getOutputStream());
        String fileName = UniqueIdentifierGenerator.generateId() + ".csv";
        ZipEntry zipEntry = new ZipEntry(fileName);
        zipOut.putNextEntry(zipEntry);
        IOUtils.copy(fin, zipOut);
        zipOut.closeEntry();
        zipOut.close();
      } catch (IOException ex) {
        // The export failed or timed out, or the client went away
        DATA_EXPORT_LOG.log(Level.WARNING, "Datapoint export was not completed: ", ex);
        abortResponse();
        asyncResponse.resume(new WebApplicationException(Response.Status.INTERNAL_SERVER_ERROR));
        return;
      }

      asyncResponse.resume(response);
    } catch (JsonProcessingException ex) {
      asyncResponse.resume(new BadRequestException(ex));
    } catch (DatapointQueryTooLargeException dqex) {
      asyncResponse.resume(
          new WebApplicationException(dqex, Response.Status.REQUEST_ENTITY_TOO_LARGE));
    } catch (DatapointExportInProgressException ex) {
      asyncResponse.resume(
          new WebApplicationException(
              ex,
              Response.status(Response.Status.TOO_MANY_REQUESTS)
                  .header(HttpHeaders.RETRY_AFTER, getExportRetryAfterSeconds())
                  .build()));
    } catch (IOException ex) {
      asyncResponse.resume(new WebApplicationException(Response.Status.INTERNAL_SERVER_ERROR));
      DATA_EXPORT_LOG.log(Level.SEVERE, "Failed to create piped output stream: ", ex);
    }
  }

  /**
   * Makes sure a client cannot mistake an incomplete export for a complete one. While nothing has
   * been sent yet, the response is reset so the error status replaces it. Once the status has been
   * sent, the body is left incomplete and the connection is closed (HTTP/1.1) or the stream is
   * reset (HTTP/2), which clients report as a failed download.
   */
  private void abortResponse() {
    if (!response.isCommitted()) {
      response.reset();
      return;
    }
    ServletRequestContext requestContext = ServletRequestContext.current();
    if (requestContext == null) {
      DATA_EXPORT_LOG.warning("Could not abort the response of an incomplete datapoint export");
      return;
    }
    try {
      requestContext.getExchange().getConnection().close();
    } catch (IOException e) {
      DATA_EXPORT_LOG.log(Level.FINE, "Failed to close the connection of a datapoint export", e);
    }
  }

  /**
   * The running export ends at the latest when the export timeout expires, so that is when a client
   * can retry. Returns {@code null}, which leaves out the header, when there is no timeout.
   */
  private Integer getExportRetryAfterSeconds() {
    int timeoutMillis = assetDatapointService.datapointExportTimeoutMillis;
    return timeoutMillis > 0 ? Math.ceilDiv(timeoutMillis, 1000) : null;
  }

  private void checkRestrictedAttributeRead(Attribute<?> attribute) {
    if (isRestrictedUser()
        && !attribute.getMeta().getValue(MetaItemType.ACCESS_RESTRICTED_READ).orElse(false)) {
      throw new WebApplicationException(Response.Status.FORBIDDEN);
    }
  }
}
