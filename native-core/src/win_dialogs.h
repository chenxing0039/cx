#pragma once
#include <string>
#include <vector>

namespace svp {
std::string openMediaFileDialog();
std::vector<std::string> openMediaFilesDialog();
std::string openFolderDialog();
std::string openProjectDialog();
std::string saveProjectDialog(const std::string& defaultName = "ShowProject.svp");
void revealInExplorer(const std::string& utf8Path);
std::vector<std::string> scanMediaDirectory(const std::string& utf8Dir);
}
