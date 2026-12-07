/*
 * Copyright 2026, OpenRemote Inc.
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
import java.math.RoundingMode
import java.util.zip.ZipFile

import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

import groovy.io.FileType

/**
 * Reports the files of one version in a Maven repository directory, by kind and by component with its largest file and
 * the largest part of that file when it's a jar. Without a signing key, it counts the signatures that signing adds.
 * Maven Central counts these toward the monthly publishing limits of the organization, except the maven-metadata.xml
 * files, and requires each kind as listed in KINDS, see https://central.sonatype.org/publish/requirements/.
 */
@DisableCachingByDefault(because = 'Only writes a report')
abstract class MavenCentralPreview extends DefaultTask {

  // In display order, with what Maven Central requires of each kind; other artifacts go before the signatures
  static final Map<String, String> KINDS = [
    'Jar'                   : 'Artifact',
    'Sources jar'           : 'Required with a jar',
    'Javadoc jar'           : 'Required with a jar',
    'POM'                   : 'Required',
    'Gradle module metadata': 'Not required, read by Gradle builds',
    '.asc signature'        : 'Required for each file except checksums',
    '.md5 checksum'         : 'Required for each file except signatures',
    '.sha1 checksum'        : 'Required for each file except signatures',
    '.sha256 checksum'      : 'Not required',
    '.sha512 checksum'      : 'Not required',
  ]

  @Internal
  abstract DirectoryProperty getRepositoryDirectory()

  @Input
  abstract Property<String> getPublicationVersion()

  @Internal
  abstract Property<String> getSummaryFile()

  @TaskAction
  void writeReport() {
    def root = repositoryDirectory.get().asFile
    def version = publicationVersion.get()
    List<Map> files = []
    if (root.directory) {
      root.eachFileRecurse(FileType.FILES) { File file ->
        def parts = root.toPath().relativize(file.toPath())*.toString()
        if (parts.size() >= 4 && parts[-2] == version && !file.name.startsWith('maven-metadata.xml')) {
          def component = "${parts[0..-4].join('.')}:${parts[-3]}".toString()
        files << [name: file.name, component: component, bytes: file.length(), file: file]
        }
      }
    }
    if (files.empty) {
      throw new GradleException("${root} holds no files of version ${version}")
    }
    def markdown = report(version, files)
    logger.lifecycle(markdown)
    if (summaryFile.present) {
      new File(summaryFile.get()) << "${markdown}\n"
    }
  }

  static String kindOf(String name) {
    def checksum = name =~ /\.(md5|sha1|sha256|sha512)$/
    if (checksum.find()) {
      return ".${checksum.group(1)} checksum".toString()
    }
    if (name.endsWith('.asc')) {
      return '.asc signature'
    }
    if (name.endsWith('-sources.jar')) {
      return 'Sources jar'
    }
    if (name.endsWith('-javadoc.jar')) {
      return 'Javadoc jar'
    }
    if (name.endsWith('.jar')) {
      return 'Jar'
    }
    if (name.endsWith('.pom')) {
      return 'POM'
    }
    if (name.endsWith('.module')) {
      return 'Gradle module metadata'
    }
    return "${name.contains('.') ? name.substring(name.lastIndexOf('.')) : name} file".toString()
  }

  /** Formats bytes as MB of 1,000,000 bytes, rounded up to 0.01 MB */
  static String mb(long bytes) {
    return BigDecimal.valueOf(bytes, 6).setScale(2, RoundingMode.CEILING).toPlainString()
  }

  /** Formats a Markdown table with each column padded to its widest cell, so it also reads aligned as plain text */
  static List<String> table(List<String> header, List<List<String>> rows, Set<Integer> numberColumns) {
    def cells = [header] + rows
    List<Integer> widths = header.indices.collect { column ->
      Math.max(3, cells.collect { it[column].length() }.max() as int)
    }
    def line = { List<String> row ->
      def padded = row.indices.collect { column ->
        numberColumns.contains(column) ? row[column].padLeft(widths[column]) : row[column].padRight(widths[column])
      }
      return "| ${padded.join(' | ')} |".toString()
    }
    def separators = widths.indices.collect { column ->
      numberColumns.contains(column) ? '-' * (widths[column] - 1) + ':' : '-' * widths[column]
    }
    return [line(header), "| ${separators.join(' | ')} |".toString()] + rows.collect(line)
  }

  /**
   * Finds the deepest directory, or set of files with one extension in a directory, that holds more than half of the
   * compressed bytes of a jar, else its largest top-level one, with its share of the jar.
   */
  static String largestPart(File jar) {
    Map<String, Long> sizes = [:]
    new ZipFile(jar).withCloseable { zip ->
      zip.entries().each { entry ->
        if (!entry.directory) {
          sizes[entry.name] = entry.compressedSize
        }
      }
    }
    long total = sizes.values().sum(0L) as long
    if (total == 0) {
      return ''
    }
    String part = null
    long partBytes = 0
    String directory = ''
    while (directory != null) {
      def groups = sizes.keySet().findAll { it.startsWith(directory) }.groupBy { partOf(directory, it) }
      def largest = groups.max { group -> group.value.sum(0L) { sizes[it] } }
      long bytes = largest.value.sum(0L) { sizes[it] } as long
      if (part != null && bytes * 2 <= total) {
        break
      }
      part = largest.value.size() == 1 ? largest.value[0] : largest.key
      partBytes = bytes
      directory = largest.key.endsWith('/') && bytes * 2 > total ? largest.key : null
    }
    return "${part} (${Math.round(partBytes * 100 / total)}%)".toString()
  }

  /** The subdirectory of a directory that holds a jar entry, or for an entry directly in it the set of its extension */
  static String partOf(String directory, String name) {
    def rest = name.substring(directory.length())
    if (rest.contains('/')) {
      return directory + rest.substring(0, rest.indexOf('/') + 1)
    }
    return rest.contains('.') ? "${directory}*${rest.substring(rest.lastIndexOf('.'))}".toString() : name
  }

  static long totalBytes(List<Map> files) {
    return files.sum(0L) { it.bytes } as long
  }

  static String report(String version, List<Map> published) {
    // Without a signing key the signatures are missing, so count one for each file except checksums, without a size
    def signed = published.any { kindOf(it.name as String) == '.asc signature' }
    List<Map> files = signed ? published : published + published.findAll {
      !kindOf(it.name as String).endsWith(' checksum')
    }.collect {
      [name: "${it.name}.asc".toString(), component: it.component, bytes: 0L]
    }
    Map<String, List<Map>> byKind = files.groupBy { kindOf(it.name as String) }
    List<String> order = KINDS.keySet().toList()
    order.addAll(order.indexOf('.asc signature'), byKind.keySet().findAll {
      !KINDS.containsKey(it)
    }.sort())
    def byComponent = files.groupBy {
      it.component as String
    }.sort { a, b ->
      totalBytes(b.value) <=> totalBytes(a.value)
    }
    def totals = "${files.size()} files, ${mb(totalBytes(files))} MB in ${byComponent.size()} components."
    if (!signed) {
      totals += " These include the ${files.size() - published.size()} `.asc` signatures that signing adds."
    }
    totals += ' Maven Central counts the files of each release toward the monthly publishing limits of the ' +
            'organization, see the [Usage Center](https://central.sonatype.com/publishing/usage).'

    List<String> lines = [
      "### Maven publications of ${version}".toString(),
      '',
      totals.toString(),
      '',
    ]
    def kindRows = order.findAll { byKind.containsKey(it) }.collect { kind ->
      def size = kind == '.asc signature' && !signed ? '' : mb(totalBytes(byKind[kind]))
      [kind, byKind[kind].size().toString(), size, KINDS[kind] ?: 'Artifact']
    }
    lines.addAll(table(['Kind', 'Files', 'Size (MB)', 'Maven Central'], kindRows, [1, 2] as Set))
    lines << ''
    def componentRows = byComponent.collect { component, componentFiles ->
      def largest = componentFiles.max { it.bytes }
      [
        component,
        componentFiles.size().toString(),
        mb(totalBytes(componentFiles)),
        kindOf(largest.name as String),
        mb(largest.bytes as long),
        largest.name.endsWith('.jar') && largest.file ? largestPart(largest.file as File) : ''
      ]
    }
    def componentHeader = ['Component', 'Files', 'Size (MB)', 'Largest file', 'Largest (MB)', 'Largest part']
    lines.addAll(table(componentHeader, componentRows, [1, 2, 4] as Set))
    return lines.join('\n')
  }
}
